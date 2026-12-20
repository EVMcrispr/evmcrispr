use revm::context::result::{EVMError, ExecutionResult};
use revm::context::{BlockEnv, CfgEnv, TxEnv};
use revm::database::CacheDB;
use revm::primitives::hardfork::SpecId;
use revm::primitives::{hex, Address, Bytes, TxKind, B256, KECCAK_EMPTY, U256};
use revm::state::{AccountInfo, Bytecode};
use revm::{Context, Database, DatabaseCommit, ExecuteEvm, MainBuilder, MainContext};
use serde::Deserialize;
use serde_json::{json, Value};

use revm::context_interface::block::BlobExcessGasAndPrice;
use revm::context_interface::Transaction;
use std::collections::HashMap;

use revm::context_interface::transaction::{AccessList, AccessListItem};
use revm::database::{AccountState, DbAccount};
use revm::interpreter::Instruction;
use revm::context_interface::cfg::gas_params::{GasId, GasParams};
use revm::InspectEvm;

use crate::db::{Miss, MissDb};
use crate::frame::{frame_ops, with_hook, FrameInspector, FrameOp, Hook};

/// The block gas limit before `set_block_header`, and a transaction's gas
/// before `set_rules`.
const BLOCK_GAS_LIMIT: u64 = 30_000_000;

/// EIP-8037's cost per state byte on the Hegota devnet (ethrex's constant).
const HEGOTA_COST_PER_STATE_BYTE: u64 = 1530;

/// Both frame schedules use Amsterdam, with different EIP-8038 prices.
/// Start from ethrex's Hegota prices and override them for proof frames.
fn frame_schedule(cfg: &mut CfgEnv, proof: bool) {
    cfg.spec = SpecId::AMSTERDAM;
    // The spec setters would turn these on; the field alone does not.
    cfg.enable_amsterdam_eip8037 = true;
    cfg.enable_amsterdam_eip2780 = true;
    let mut params = GasParams::new_spec(SpecId::AMSTERDAM);
    params.override_gas([
        // A cold access is 3000 in all (the warm 100 is charged as well).
        (GasId::cold_storage_cost(), 2900),
        (GasId::cold_storage_additional_cost(), 2900),
        (GasId::cold_account_additional_cost(), 2900),
        // The first change of a slot this transaction (STORAGE_WRITE).
        (GasId::sstore_set_without_load_cost(), 10_000),
        (GasId::sstore_reset_without_cold_load_cost(), 10_000),
        (GasId::transfer_value_cost(), 10_300),
        (GasId::create(), 11_000),
        // Value to an empty account (ACCOUNT_WRITE), besides its state gas.
        (GasId::new_account_cost_for_selfdestruct(), 8_000),
    ]);
    if proof {
        // Proof-frame devnet. The warm read (100) is charged separately.
        params.override_gas([
            (GasId::cold_storage_cost(), 2000),
            (GasId::cold_storage_additional_cost(), 2000),
            (GasId::transfer_value_cost(), 11_300),
            (GasId::create(), 12_000),
            (GasId::new_account_cost_for_selfdestruct(), 9_000),
            (GasId::sstore_clearing_slot_refund(), 11_616),
        ]);
    }
    cfg.gas_params = params;
    // The transfer logs come from the frame inspector, as measured there.
    cfg.amsterdam_eip7708_disabled = true;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TxJson {
    from: String,
    #[serde(default)]
    to: Option<String>,
    #[serde(default)]
    data: Option<String>,
    #[serde(default)]
    value: Option<String>,
    #[serde(default)]
    gas: Option<String>,
    #[serde(default)]
    nonce: Option<String>,
    /// EIP-1559 fees, both set or neither: the TS side has resolved and
    /// checked them (`chargedFees`). Without them the transaction is free.
    #[serde(default)]
    max_fee_per_gas: Option<String>,
    #[serde(default)]
    max_priority_fee_per_gas: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrameCallJson {
    from: String,
    to: String,
    #[serde(default)]
    data: Option<String>,
    #[serde(default)]
    value: Option<String>,
    gas: String,
    gas_price: Option<String>,
    is_static: bool,
    /// EIP-7708 transfer logs for this call.
    #[serde(default)]
    transfer_logs: bool,
    /// "hegota" or "proof": Amsterdam with pinned EIP-8038 prices.
    #[serde(default)]
    schedule: Option<String>,
    /// The call's EIP-8037 state-gas pool under either schedule.
    #[serde(default)]
    state_gas: Option<String>,
    #[serde(default)]
    opcodes: Vec<FrameOp>,
    /// What the action's earlier calls warmed: one transaction's frames
    /// share their warm addresses and slots (EIP-2929).
    #[serde(default)]
    access_list: Vec<WarmJson>,
    /// Opcodes whose steps the result reports.
    #[serde(default)]
    observe: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WarmJson {
    address: String,
    #[serde(default)]
    storage_keys: Vec<String>,
}

/// Plain-Rust fork state; `RevmFork` in lib.rs is the thin wasm-bindgen shell.
/// Every fallible method returns a JSON envelope string — misses are expected
/// control flow, so structured returns beat exceptions (which would poison the
/// wasm instance on panic and lose the miss payload).
pub struct Fork {
    db: CacheDB<MissDb>,
    chain_id: u64,
    base_block_number: u64,
    mined_blocks: u64,
    base_timestamp: u64,
    timestamp_offset: u64,
    /// The forked block's base fee: the block's `basefee` for every run, and
    /// what a transaction that gives fees pays at least.
    base_fee: u64,
    /// The forked block's gas limit, PREVRANDAO, blob base fee and slot:
    /// what GASLIMIT, PREVRANDAO, BLOBBASEFEE and SLOTNUM answer
    /// (`set_block_header`).
    block_gas_limit: u64,
    prevrandao: B256,
    excess_blob_gas: u64,
    blob_base_fee: u128,
    slot_number: u64,
    /// The forked chain's rules at the forked block (`set_rules`), and the
    /// gas a transaction that gives none runs with under them.
    spec: SpecId,
    default_gas: u64,
    /// Open checkpoints, innermost last: each account's cached state before
    /// the first change made under it.
    checkpoints: Vec<HashMap<Address, Option<DbAccount>>>,
    /// What changed since `start_trace`, each value as it was before its
    /// first change: what a transaction's POST_TX frames read (TXTRACE).
    trace: Option<TraceRecord>,
}

#[derive(Default)]
struct TraceRecord {
    /// Balance and code hash before the account's first change.
    accounts: HashMap<Address, (U256, B256)>,
    /// A slot's value before its first change.
    slots: HashMap<(Address, U256), U256>,
}

impl Fork {
    pub fn new(chain_id: u64, block_number: u64, base_timestamp: u64, base_fee: u64) -> Self {
        let mut db = CacheDB::new(MissDb::default());
        // The handler loads the block beneficiary on every execution. Our block
        // context is synthetic (coinbase = zero), so seed it empty
        // instead of letting every fork pay an upstream fetch for 0x0.
        db.insert_account_info(Address::ZERO, AccountInfo::default());
        Fork {
            db,
            chain_id,
            base_block_number: block_number,
            mined_blocks: 0,
            base_timestamp,
            timestamp_offset: 0,
            base_fee,
            block_gas_limit: BLOCK_GAS_LIMIT,
            prevrandao: B256::ZERO,
            excess_blob_gas: 0,
            blob_base_fee: 1,
            slot_number: 0,
            spec: SpecId::PRAGUE,
            default_gas: BLOCK_GAS_LIMIT,
            checkpoints: Vec::new(),
            trace: None,
        }
    }

    // ── checkpoints ──

    /// Keeps `address`'s cached state, the first time it changes under the
    /// innermost checkpoint.
    fn record(&mut self, address: Address) {
        if self.checkpoints.is_empty() {
            return;
        }
        let prior = self.db.cache.accounts.get(&address).cloned();
        let top = self.checkpoints.last_mut().unwrap();
        top.entry(address).or_insert(prior);
    }

    fn record_state(&mut self, state: &revm::state::EvmState) {
        let touched: Vec<Address> = state
            .iter()
            .filter(|(_, a)| a.is_touched())
            .map(|(addr, _)| *addr)
            .collect();
        for address in &touched {
            self.record(*address);
        }
        if let Some(trace) = self.trace.as_mut() {
            for address in touched {
                // The cache still holds the account as it was before this
                // change (the commit comes after).
                let before = self
                    .db
                    .cache
                    .accounts
                    .get(&address)
                    .map(|a| (a.info.balance, a.info.code_hash))
                    .unwrap_or((U256::ZERO, KECCAK_EMPTY));
                trace.accounts.entry(address).or_insert(before);
                for (slot, value) in &state[&address].storage {
                    if value.is_changed() {
                        trace
                            .slots
                            .entry((address, *slot))
                            .or_insert(value.original_value);
                    }
                }
            }
        }
    }

    /// Starts recording what changes, for `state_changes`.
    pub fn start_trace(&mut self) {
        self.trace = Some(TraceRecord::default());
    }

    /// Stops recording: the module action that read it has ended.
    pub fn stop_trace(&mut self) {
        self.trace = None;
    }

    /// The net changes since `start_trace`, each list sorted ascending by
    /// address (slots then by slot): balances, slots and code hashes whose
    /// value now differs from before their first change.
    pub fn state_changes(&self) -> String {
        let Some(trace) = &self.trace else {
            return error_env("no trace started");
        };
        let now = |address: &Address| {
            self.db
                .cache
                .accounts
                .get(address)
                .map(|a| (a.info.balance, a.info.code_hash))
                .unwrap_or((U256::ZERO, KECCAK_EMPTY))
        };
        let mut addresses: Vec<&Address> = trace.accounts.keys().collect();
        addresses.sort();
        let mut balances = Vec::new();
        let mut codes = Vec::new();
        for address in addresses {
            let (balance, code) = trace.accounts[address];
            let (balance_now, code_now) = now(address);
            if balance != balance_now {
                balances.push(json!({
                    "address": addr_hex(address),
                    "before": u256_hex(balance),
                    "after": u256_hex(balance_now),
                }));
            }
            if code != code_now {
                codes.push(json!({
                    "address": addr_hex(address),
                    "before": format!("{code:?}"),
                    "after": format!("{code_now:?}"),
                }));
            }
        }
        let mut keys: Vec<&(Address, U256)> = trace.slots.keys().collect();
        keys.sort();
        let mut slots = Vec::new();
        for key in keys {
            let before = trace.slots[key];
            // A slot the cache no longer holds was put back by a reverted
            // checkpoint (its account's snapshot predates reading it): it is
            // unchanged, unless the account's storage was cleared.
            let after = match self.db.cache.accounts.get(&key.0) {
                Some(account) => match account.storage.get(&key.1) {
                    Some(value) => *value,
                    None if matches!(
                        account.account_state,
                        AccountState::StorageCleared | AccountState::NotExisting
                    ) =>
                    {
                        U256::ZERO
                    }
                    None => before,
                },
                None => before,
            };
            if before != after {
                slots.push(json!({
                    "address": addr_hex(&key.0),
                    "slot": format!("{:#066x}", key.1),
                    "before": u256_hex(before),
                    "after": u256_hex(after),
                }));
            }
        }
        json!({
            "kind": "value",
            "value": { "balances": balances, "slots": slots, "codes": codes },
        })
        .to_string()
    }

    pub fn checkpoint(&mut self) {
        self.checkpoints.push(HashMap::new());
    }

    /// Keeps what changed since the checkpoint, under the one around it.
    pub fn commit_checkpoint(&mut self) -> String {
        let Some(top) = self.checkpoints.pop() else {
            return error_env("no checkpoint to commit");
        };
        if let Some(parent) = self.checkpoints.last_mut() {
            for (address, prior) in top {
                parent.entry(address).or_insert(prior);
            }
        }
        ok_env()
    }

    /// Undoes what changed since the checkpoint. State read from upstream
    /// meanwhile stays cached: only changed accounts are put back.
    pub fn revert_checkpoint(&mut self) -> String {
        let Some(top) = self.checkpoints.pop() else {
            return error_env("no checkpoint to revert");
        };
        for (address, prior) in top {
            match prior {
                Some(account) => {
                    self.db.cache.accounts.insert(address, account);
                }
                None => {
                    self.db.cache.accounts.remove(&address);
                }
            }
        }
        ok_env()
    }

    pub fn block_number(&self) -> u64 {
        self.base_block_number + self.mined_blocks
    }

    pub fn mine(&mut self, blocks: u64) {
        self.mined_blocks += blocks;
    }

    pub fn increase_time(&mut self, seconds: u64) {
        self.timestamp_offset += seconds;
    }

    // ── cache seeding ──

    pub fn insert_account(&mut self, addr: &str, balance: &str, nonce: u64, code: &str) -> String {
        match self.build_account(balance, nonce, code) {
            Ok(info) => match parse_addr(addr) {
                Ok(a) => {
                    self.db.insert_account_info(a, info);
                    ok_env()
                }
                Err(e) => error_env(&e),
            },
            Err(e) => error_env(&e),
        }
    }

    pub fn insert_storage(&mut self, addr: &str, slot: &str, value: &str) -> String {
        let (a, s, v) = match (parse_addr(addr), parse_u256(slot), parse_u256(value)) {
            (Ok(a), Ok(s), Ok(v)) => (a, s, v),
            (a, s, v) => return error_env(&first_err(&[a.err(), s.err(), v.err()])),
        };
        match self.db.insert_account_storage(a, s, v) {
            Ok(()) => ok_env(),
            Err(m) => miss_env(&m),
        }
    }

    pub fn insert_block_hash(&mut self, number: u64, hash: &str) -> String {
        match parse_b256(hash) {
            Ok(h) => {
                self.db.cache.block_hashes.insert(U256::from(number), h);
                ok_env()
            }
            Err(e) => error_env(&e),
        }
    }

    // ── cheatcodes ──

    pub fn set_balance(&mut self, addr: &str, balance: &str) -> String {
        let (a, b) = match (parse_addr(addr), parse_u256(balance)) {
            (Ok(a), Ok(b)) => (a, b),
            (a, b) => return error_env(&first_err(&[a.err(), b.err()])),
        };
        match self.db.basic(a) {
            Ok(info) => {
                let mut info = info.unwrap_or_default();
                info.balance = b;
                self.record(a);
                self.db.insert_account_info(a, info);
                ok_env()
            }
            Err(m) => miss_env(&m),
        }
    }

    pub fn set_code(&mut self, addr: &str, code: &str) -> String {
        let a = match parse_addr(addr) {
            Ok(a) => a,
            Err(e) => return error_env(&e),
        };
        let (bytecode, code_hash) = match build_bytecode(code) {
            Ok(bc) => bc,
            Err(e) => return error_env(&e),
        };
        match self.db.basic(a) {
            Ok(info) => {
                let mut info = info.unwrap_or_default();
                info.code_hash = code_hash;
                info.code = Some(bytecode);
                self.record(a);
                self.db.insert_account_info(a, info);
                ok_env()
            }
            Err(m) => miss_env(&m),
        }
    }

    pub fn set_storage(&mut self, addr: &str, slot: &str, value: &str) -> String {
        if let Ok(a) = parse_addr(addr) {
            self.record(a);
        }
        self.insert_storage(addr, slot, value)
    }

    // ── reads (transport backing) ──

    pub fn get_balance(&mut self, addr: &str) -> String {
        match parse_addr(addr) {
            Ok(a) => match self.db.basic(a) {
                Ok(info) => value_env(&u256_hex(info.map(|i| i.balance).unwrap_or_default())),
                Err(m) => miss_env(&m),
            },
            Err(e) => error_env(&e),
        }
    }

    pub fn get_code(&mut self, addr: &str) -> String {
        match parse_addr(addr) {
            Ok(a) => match self.db.basic(a) {
                Ok(info) => {
                    let bytes = info
                        .and_then(|i| i.code)
                        .map(|c| c.original_bytes())
                        .unwrap_or_default();
                    value_env(&bytes_hex(&bytes))
                }
                Err(m) => miss_env(&m),
            },
            Err(e) => error_env(&e),
        }
    }

    pub fn get_storage(&mut self, addr: &str, slot: &str) -> String {
        let (a, s) = match (parse_addr(addr), parse_u256(slot)) {
            (Ok(a), Ok(s)) => (a, s),
            (a, s) => return error_env(&first_err(&[a.err(), s.err()])),
        };
        match self.db.storage(a, s) {
            Ok(v) => value_env(&u256_hex(v)),
            Err(m) => miss_env(&m),
        }
    }

    pub fn get_nonce(&mut self, addr: &str) -> String {
        match parse_addr(addr) {
            Ok(a) => match self.db.basic(a) {
                Ok(info) => value_env(&format!("{:#x}", info.map(|i| i.nonce).unwrap_or(0))),
                Err(m) => miss_env(&m),
            },
            Err(e) => error_env(&e),
        }
    }

    pub fn set_nonce(&mut self, addr: &str, nonce: u64) -> String {
        let a = match parse_addr(addr) {
            Ok(a) => a,
            Err(e) => return error_env(&e),
        };
        match self.db.basic(a) {
            Ok(info) => {
                let mut info = info.unwrap_or_default();
                info.nonce = nonce;
                self.record(a);
                self.db.insert_account_info(a, info);
                ok_env()
            }
            Err(m) => miss_env(&m),
        }
    }

    /// One top-level call of a module's simulation: the frame's gas and
    /// static flag, no nonce change, the added opcodes answered by `hook`.
    /// Committed when it succeeds.
    pub fn frame_call(&mut self, call_json: &str, hook: &mut Hook<'_>) -> String {
        let call: FrameCallJson = match serde_json::from_str(call_json) {
            Ok(c) => c,
            Err(e) => return error_env(&format!("invalid frame call json: {e}")),
        };
        let (caller, to, gas) = match (parse_addr(&call.from), parse_addr(&call.to), parse_u256(&call.gas)) {
            (Ok(c), Ok(t), Ok(g)) => match u64::try_from(g) {
                Ok(g) => (c, t, g),
                Err(_) => return error_env(&format!("frame gas {g} is out of range")),
            },
            (c, t, g) => return error_env(&first_err(&[c.err(), t.err(), g.err()])),
        };
        let mut warm = Vec::with_capacity(call.access_list.len());
        for item in &call.access_list {
            let address = match parse_addr(&item.address) {
                Ok(a) => a,
                Err(e) => return error_env(&e),
            };
            let mut storage_keys = Vec::with_capacity(item.storage_keys.len());
            for key in &item.storage_keys {
                match parse_b256(key) {
                    Ok(k) => storage_keys.push(k),
                    Err(e) => return error_env(&e),
                }
            }
            warm.push(AccessListItem { address, storage_keys });
        }
        let value = match call.value.as_deref().map(parse_u256).transpose() {
            Ok(v) => v.unwrap_or_default(),
            Err(e) => return error_env(&e),
        };
        let data = match call.data.as_deref().map(parse_bytes).transpose() {
            Ok(d) => d.unwrap_or_default(),
            Err(e) => return error_env(&e),
        };
        let nonce = self.db.cache.accounts.get(&caller).map(|a| a.info.nonce).unwrap_or(0);
        let gas_price = match call.gas_price.as_deref().map(parse_u256).transpose() {
            Ok(price) => match u128::try_from(price.unwrap_or_default()) {
                Ok(price) => price,
                Err(_) => return error_env("frame gas price out of range"),
            },
            Err(e) => return error_env(&e),
        };
        // Whether an earlier frame warmed this frame's target.
        let target_warm = warm.iter().any(|item| item.address == to);
        let caller_warm = warm.iter().any(|item| item.address == caller);
        // The transaction's own limit covers any intrinsic cost; the call
        // itself gets the frame's gas (FrameInspector).
        let tx_env = TxEnv {
            tx_type: if warm.is_empty() { 0 } else { 1 },
            access_list: AccessList(warm),
            caller,
            gas_limit: BLOCK_GAS_LIMIT.saturating_add(gas),
            gas_price,
            kind: TxKind::Call(to),
            value,
            data,
            nonce,
            chain_id: Some(self.chain_id),
            ..Default::default()
        };
        let opcodes: HashMap<_, _> = call.opcodes.into_iter().map(|o| (o.opcode, o)).collect();

        // A frame sends value its caller has, or fails: no balance is made
        // up (gas is free, so only the value is checked).
        let mut cfg = self.cfg_env();
        cfg.disable_balance_check = false;
        // The frame's own limit bounds it, not EIP-7825's (Osaka).
        cfg.tx_gas_limit_cap = Some(u64::MAX);
        let proof = call.schedule.as_deref() == Some("proof");
        let scheduled = proof || call.schedule.as_deref() == Some("hegota");
        let state_gas = match call.state_gas.as_deref().map(parse_u256).transpose() {
            Ok(g) => g.unwrap_or_default().saturating_to::<u64>(),
            Err(e) => return error_env(&e),
        };
        let mut inspector = FrameInspector::new(gas, call.is_static, call.transfer_logs)
            .with_observed(&call.observe);
        // revm charges the transaction's top-level transfer outside the
        // inspector. Reserve it from this frame before executing any code.
        let mut transfer_cost = 0;
        if proof && !value.is_zero() {
            let before_dispatch = |mut result: Value| {
                result["accessed"] = json!([]);
                if !call.observe.is_empty() {
                    result["steps"] = json!([]);
                }
                result.to_string()
            };
            // The entry charge was already paid. An unaffordable transfer
            // reverts before the new-account state charge or dispatch.
            let balance = match self.db.basic(caller) {
                Ok(info) => info.map(|a| a.balance).unwrap_or_default(),
                Err(m) => return miss_env(&m),
            };
            if balance < value {
                return before_dispatch(json!({
                    "kind": "revert",
                    "revertData": "0x",
                    "gasUsed": 0,
                }));
            }
            let recipient = match self.db.basic(to) {
                Ok(info) => info.unwrap_or_default(),
                Err(m) => return miss_env(&m),
            };
            if recipient.is_empty() {
                transfer_cost = 120 * HEGOTA_COST_PER_STATE_BYTE;
                if transfer_cost > state_gas {
                    return before_dispatch(json!({
                        "kind": "halt",
                        "reason": "OutOfGas",
                        "gasUsed": gas,
                    }));
                }
            }
        }
        if scheduled {
            frame_schedule(&mut cfg, proof);
            inspector = inspector.with_state_pool(state_gas - transfer_cost, HEGOTA_COST_PER_STATE_BYTE, proof);
            if proof && !caller_warm && caller != to {
                inspector = inspector.with_cold_address(caller);
            } else if !proof && !target_warm {
                inspector = inspector.with_cold_address(to);
            }
        }
        let db = std::mem::replace(&mut self.db, CacheDB::new(MissDb::default()));
        let mut evm = Context::mainnet()
            .with_db(db)
            .with_cfg(cfg)
            .with_block(self.block_env())
            .build_mainnet_with_inspector(inspector);
        let ops = frame_ops();
        for (&byte, op) in &opcodes {
            evm.instruction
                .insert_instruction(byte, Instruction::new(ops[byte as usize]), op.base_gas.unwrap_or(3));
        }
        if scheduled {
            // EIP-8038: EXTCODESIZE and EXTCODECOPY read the code as well as
            // the account, one more warm access (100) than their access cost.
            // Their static gas: the warm read (100) and EIP-8038's code
            // read (100); the cold surcharge stays dynamic.
            for op in [0x3bu8, 0x3c] {
                let instruction = if op == 0x3b {
                    Instruction::new(revm::interpreter::instructions::host::extcodesize)
                } else {
                    Instruction::new(revm::interpreter::instructions::host::extcodecopy)
                };
                evm.instruction.insert_instruction(op, instruction, 200);
            }
        }
        // One transaction's frames run as successive calls here, but a slot's
        // original value (EIP-2200, and EIP-8038's first-change write cost)
        // is its value at the transaction's start: the slots earlier frames
        // changed go in with that original.
        if let Some(trace) = &self.trace {
            for (&(address, key), &before) in &trace.slots {
                use revm::context::JournalTr;
                if evm.ctx.journaled_state.load_account(address).is_err() {
                    continue;
                }
                if evm.ctx.journaled_state.sload(address, key).is_err() {
                    continue;
                }
                if let Some(slot) = evm
                    .ctx
                    .journaled_state
                    .state
                    .get_mut(&address)
                    .and_then(|a| a.storage.get_mut(&key))
                {
                    slot.original_value = before;
                }
            }
        }
        let (res, failure) = with_hook(opcodes, hook, || evm.inspect_tx(tx_env));
        let spent = evm.inspector.spent.unwrap_or(0);
        let mut state_spent = evm.inspector.state_spent;
        let refund = evm.inspector.refund;
        let steps: Vec<Value> = std::mem::take(&mut evm.inspector.steps)
            .into_iter()
            .map(|(index, op, address, stack)| {
                json!({
                    "index": index,
                    "opcode": op,
                    "address": format!("{address:?}"),
                    "stack": stack.iter().map(|w| format!("{w:#x}")).collect::<Vec<_>>(),
                })
            })
            .collect();
        let observing = !call.observe.is_empty();
        self.db = evm.ctx.journaled_state.database;

        match res {
            Ok(mut out) => {
                let accessed = accessed_json(&out.state);
                if let ExecutionResult::Success { .. } = out.result {
                    state_spent += transfer_cost;
                    // A frame uses no nonce of its caller's: revm bumped it
                    // once for the transaction; a CREATE's bumps stay.
                    if let Some(account) = out.state.get_mut(&caller) {
                        account.info.nonce = account.info.nonce.saturating_sub(1);
                    }
                    self.record_state(&out.state);
                    self.db.commit(out.state);
                }
                let mut env: Value = serde_json::from_str(&frame_env(out.result, spent, failure)).unwrap();
                env["accessed"] = accessed;
                env["stateGasUsed"] = json!(state_spent);
                env["gasRefund"] = json!(refund);
                if observing {
                    env["steps"] = Value::Array(steps);
                }
                env.to_string()
            }
            Err(EVMError::Database(m)) => miss_env(&m),
            // Value the caller does not have: the frame fails.
            Err(EVMError::Transaction(e)) => json!({
                "kind": "halt",
                "reason": format!("{e:?}"),
                "gasUsed": 0,
                "accessed": [],
            })
            .to_string(),
            Err(e) => error_env(&format!("{e:?}")),
        }
    }

    // ── execution ──

    pub fn call(&mut self, tx_json: &str) -> String {
        self.execute(tx_json, false)
    }

    pub fn transact(&mut self, tx_json: &str) -> String {
        self.execute(tx_json, true)
    }

    fn execute(&mut self, tx_json: &str, commit: bool) -> String {
        let tx: TxJson = match serde_json::from_str(tx_json) {
            Ok(t) => t,
            Err(e) => return error_env(&format!("invalid tx json: {e}")),
        };
        let tx_env = match self.build_tx_env(&tx) {
            Ok(t) => t,
            Err(e) => return error_env(&e),
        };
        // An explicit nonce override (--nonce) also rewrites the cached
        // account nonce so revm's CREATE-address derivation and the tx agree,
        // whichever of the two it consults.
        if tx.nonce.is_some() {
            if let Some(acc) = self.db.cache.accounts.get_mut(&tx_env.caller) {
                acc.info.nonce = tx_env.nonce;
            }
        }

        // No blanket `Database for &mut T` in revm 42, so hand the CacheDB to the
        // EVM by value and take it back out of the context afterwards.
        // A transaction that gives fees is held to the base fee and pays
        // them; one that gives none runs free, at a zero gas price.
        let mut cfg = self.cfg_env();
        cfg.disable_base_fee = tx.max_fee_per_gas.is_none();
        let db = std::mem::replace(&mut self.db, CacheDB::new(MissDb::default()));
        db.db.record(true);
        let mut evm = Context::mainnet()
            .with_db(db)
            .with_cfg(cfg)
            .with_block(self.block_env())
            .build_mainnet();
        let res = evm.transact(tx_env.clone());
        self.db = evm.ctx.journaled_state.database;
        self.db.db.record(false);

        // A run that met cold state ran on empty answers for it: its result
        // is discarded, and what those answers put in the cache with it.
        let misses = self.db.db.take_misses();
        if !misses.is_empty() {
            self.forget(&misses);
            return misses_env(&misses);
        }

        match res {
            Ok(mut out) => {
                let mut changes = Vec::new();
                if commit {
                    if let ExecutionResult::Success { gas, .. } = &out.result {
                        let gas_used = gas.tx_gas_used();
                        // revm charges nothing (`disable_fee_charge`): the
                        // fee is what the gas used costs, taken here.
                        if tx_env.tx_type == 2 {
                            let price = tx_env.effective_gas_price(self.base_fee as u128);
                            let fee = U256::from(price) * U256::from(gas_used);
                            let Some(sender) = out.state.get_mut(&tx_env.caller) else {
                                return error_env("the sender is missing from the transaction's state");
                            };
                            // Nothing is committed: the TS side words it.
                            if sender.info.balance < fee {
                                return json!({
                                    "kind": "unpaidFee",
                                    "fee": u256_hex(fee),
                                    "balance": u256_hex(sender.info.balance),
                                })
                                .to_string();
                            }
                            sender.info.balance -= fee;
                        }
                        changes = self.balance_changes(&out.state);
                        self.record_state(&out.state);
                        self.db.commit(out.state);
                    }
                }
                result_env(out.result, changes)
            }
            Err(EVMError::Database(m)) => miss_env(&m),
            Err(e) => error_env(&format!("{e:?}")),
        }
    }

    /// Remove from the cache what a recording run's empty answers put there:
    /// an account that missed was cached as not existing, a slot as zero, a
    /// block hash as zero. None of them was cached before the run, or it
    /// would not have missed.
    fn forget(&mut self, misses: &[Miss]) {
        for miss in misses {
            match miss {
                Miss::Account(a) => {
                    self.db.cache.accounts.remove(a);
                }
                Miss::Storage(a, k) => {
                    if let Some(account) = self.db.cache.accounts.get_mut(a) {
                        account.storage.remove(k);
                    }
                }
                Miss::BlockHash(n) => {
                    self.db.cache.block_hashes.remove(&U256::from(*n));
                }
                Miss::CodeByHash(_) => {}
            }
        }
    }

    /// The native balance of every account the transaction changed: its
    /// value in the cache before the commit, against the state the run
    /// left. Value sent by a call at any depth and a selfdestruct are all
    /// in that state; an account it only read is not touched.
    fn balance_changes(&self, state: &revm::state::EvmState) -> Vec<Value> {
        let mut out = Vec::new();
        for (address, account) in state.iter() {
            if !account.is_touched() {
                continue;
            }
            let before = self
                .db
                .cache
                .accounts
                .get(address)
                .map(|a| a.info.balance)
                .unwrap_or_default();
            let after = account.info.balance;
            if before != after {
                out.push(json!({
                    "address": addr_hex(address),
                    "before": format!("{before:#x}"),
                    "after": format!("{after:#x}"),
                }));
            }
        }
        out
    }

    fn build_tx_env(&self, tx: &TxJson) -> Result<TxEnv, String> {
        let caller = parse_addr(&tx.from)?;
        let kind = match &tx.to {
            Some(to) => TxKind::Call(parse_addr(to)?),
            None => TxKind::Create,
        };
        let value = tx.value.as_deref().map(parse_u256).transpose()?.unwrap_or_default();
        let data: Bytes = tx.data.as_deref().map(parse_bytes).transpose()?.unwrap_or_default();
        let gas_limit = tx
            .gas
            .as_deref()
            .map(parse_u256)
            .transpose()?
            .map(|g| g.try_into().unwrap_or(u64::MAX))
            .unwrap_or(self.default_gas);
        // Nonce from the tx when set explicitly (--nonce), otherwise from the
        // cached account so the journal bumps it on commit; a cold caller
        // raises an account miss during execution anyway, and
        // disable_nonce_check makes any residual mismatch harmless.
        let nonce = match &tx.nonce {
            Some(n) => parse_u256(n)?
                .try_into()
                .map_err(|_| format!("nonce out of range: {n}"))?,
            None => self
                .db
                .cache
                .accounts
                .get(&caller)
                .map(|a| a.info.nonce)
                .unwrap_or(0),
        };
        let fee = |v: &Option<String>| -> Result<Option<u128>, String> {
            v.as_deref()
                .map(|f| parse_u256(f).and_then(|n| u128::try_from(n).map_err(|_| format!("fee out of range: {f}"))))
                .transpose()
        };
        let (max_fee, tip) = (fee(&tx.max_fee_per_gas)?, fee(&tx.max_priority_fee_per_gas)?);
        Ok(TxEnv {
            tx_type: if max_fee.is_some() { 2 } else { 0 },
            caller,
            gas_limit,
            gas_price: max_fee.unwrap_or(0),
            gas_priority_fee: tip,
            kind,
            value,
            data,
            nonce,
            chain_id: Some(self.chain_id),
            ..Default::default()
        })
    }

    fn cfg_env(&self) -> CfgEnv {
        // The spec's own gas table, and from Amsterdam its state gas
        // (EIP-8037) and transaction costs (EIP-2780): setting the field
        // alone would keep Prague's.
        let mut cfg = CfgEnv::new_with_spec(self.spec);
        cfg.chain_id = self.chain_id;
        cfg.tx_chain_id_check = false;
        cfg.disable_nonce_check = true;
        cfg.disable_balance_check = true;
        cfg.disable_block_gas_limit = true;
        cfg.disable_eip3607 = true;
        cfg.disable_base_fee = true;
        // A fork charges a fee itself, on the gas used (`execute`).
        cfg.disable_fee_charge = true;
        cfg
    }

    fn block_env(&self) -> BlockEnv {
        BlockEnv {
            number: U256::from(self.block_number()),
            beneficiary: Address::ZERO,
            timestamp: U256::from(self.base_timestamp + self.timestamp_offset),
            gas_limit: self.block_gas_limit,
            basefee: self.base_fee,
            difficulty: U256::ZERO,
            prevrandao: Some(self.prevrandao),
            blob_excess_gas_and_price: Some(BlobExcessGasAndPrice {
                excess_blob_gas: self.excess_blob_gas,
                blob_gasprice: self.blob_base_fee,
            }),
            slot_num: self.slot_number,
            ..Default::default()
        }
    }

    /// The rules the forked chain runs at the forked block ("prague",
    /// "osaka" or "amsterdam"), and the gas a transaction that gives none
    /// runs with: what the chain would let it have.
    pub fn set_rules(&mut self, spec: &str, default_gas: u64) -> String {
        let spec = match spec {
            "prague" => SpecId::PRAGUE,
            "osaka" => SpecId::OSAKA,
            "amsterdam" => SpecId::AMSTERDAM,
            other => return error_env(&format!("unknown rules: {other}")),
        };
        self.spec = spec;
        self.default_gas = default_gas;
        ok_env()
    }

    /// The forked block's gas limit, PREVRANDAO (its mixHash), blob gas
    /// and slot: what a contract reads of its block. Transactions are not capped by
    /// the gas limit (the block gas limit check is off).
    pub fn set_block_header(
        &mut self,
        gas_limit: u64,
        prevrandao: &str,
        excess_blob_gas: u64,
        blob_base_fee: &str,
        slot_number: u64,
    ) -> String {
        match (parse_b256(prevrandao), parse_u256(blob_base_fee)) {
            (Ok(randao), Ok(fee)) => {
                self.block_gas_limit = gas_limit;
                self.prevrandao = randao;
                self.excess_blob_gas = excess_blob_gas;
                self.blob_base_fee = fee.saturating_to::<u128>();
                self.slot_number = slot_number;
                json!({ "kind": "ok" }).to_string()
            }
            (r, f) => error_env(&first_err(&[r.err(), f.err()])),
        }
    }

    fn build_account(&self, balance: &str, nonce: u64, code: &str) -> Result<AccountInfo, String> {
        let (bytecode, code_hash) = build_bytecode(code)?;
        let mut info = AccountInfo::default();
        info.balance = parse_u256(balance)?;
        info.nonce = nonce;
        info.code_hash = code_hash;
        info.code = Some(bytecode);
        Ok(info)
    }
}

// ── parsing helpers ──

fn parse_addr(s: &str) -> Result<Address, String> {
    s.parse::<Address>().map_err(|e| format!("invalid address {s}: {e}"))
}

fn parse_u256(s: &str) -> Result<U256, String> {
    let stripped = s.strip_prefix("0x").unwrap_or(s);
    if stripped.is_empty() {
        return Ok(U256::ZERO);
    }
    U256::from_str_radix(stripped, 16).map_err(|e| format!("invalid hex quantity {s}: {e}"))
}

fn parse_b256(s: &str) -> Result<B256, String> {
    s.parse::<B256>().map_err(|e| format!("invalid hash {s}: {e}"))
}

fn parse_bytes(s: &str) -> Result<Bytes, String> {
    hex::decode(s)
        .map(Bytes::from)
        .map_err(|e| format!("invalid hex data {s}: {e}"))
}

fn build_bytecode(code: &str) -> Result<(Bytecode, B256), String> {
    let bytes = parse_bytes(code)?;
    if bytes.is_empty() {
        return Ok((Bytecode::default(), revm::primitives::KECCAK_EMPTY));
    }
    // new_raw_checked classifies raw 0xef0100‖addr bytes as an EIP-7702
    // delegation designator — required by the fork command's batched path.
    let bytecode =
        Bytecode::new_raw_checked(bytes).map_err(|e| format!("invalid bytecode: {e}"))?;
    let hash = bytecode.hash_slow();
    Ok((bytecode, hash))
}

// ── envelope helpers ──

fn u256_hex(v: U256) -> String {
    format!("0x{v:x}")
}

fn bytes_hex(b: &Bytes) -> String {
    hex::encode_prefixed(b)
}

fn addr_hex(a: &Address) -> String {
    format!("{a:?}")
}

fn ok_env() -> String {
    json!({ "kind": "ok" }).to_string()
}

fn value_env(v: &str) -> String {
    json!({ "kind": "value", "value": v }).to_string()
}

fn error_env(message: &str) -> String {
    json!({ "kind": "error", "message": message }).to_string()
}

fn first_err(errs: &[Option<String>]) -> String {
    errs.iter()
        .flatten()
        .next()
        .cloned()
        .unwrap_or_else(|| "invalid input".to_string())
}

fn miss_env(m: &Miss) -> String {
    misses_env(std::slice::from_ref(m))
}

fn misses_env(misses: &[Miss]) -> String {
    let misses: Vec<Value> = misses.iter().map(miss_json).collect();
    json!({ "kind": "misses", "misses": misses }).to_string()
}

fn miss_json(m: &Miss) -> Value {
    match m {
        Miss::Account(a) => json!({ "type": "account", "address": addr_hex(a) }),
        Miss::Storage(a, k) => {
            json!({ "type": "storage", "address": addr_hex(a), "slot": u256_hex(*k) })
        }
        Miss::BlockHash(n) => json!({ "type": "blockhash", "number": n }),
        Miss::CodeByHash(h) => json!({ "type": "codehash", "hash": format!("{h:?}") }),
    }
}

fn result_env(result: ExecutionResult, balance_changes: Vec<Value>) -> String {
    match result {
        ExecutionResult::Success { gas, logs, output, .. } => {
            let logs: Vec<Value> = logs
                .iter()
                .map(|l| {
                    json!({
                        "address": addr_hex(&l.address),
                        "topics": l.data.topics().iter().map(|t| format!("{t:?}")).collect::<Vec<_>>(),
                        "data": bytes_hex(&l.data.data),
                    })
                })
                .collect();
            json!({
                "kind": "success",
                "contractAddress": output.address().map(addr_hex),
                "returnData": bytes_hex(output.data()),
                "gasUsed": gas.tx_gas_used(),
                "logs": logs,
                "balanceChanges": balance_changes,
            })
            .to_string()
        }
        ExecutionResult::Revert { output, .. } => {
            json!({ "kind": "revert", "revertData": bytes_hex(&output) }).to_string()
        }
        ExecutionResult::Halt { reason, .. } => {
            json!({ "kind": "halt", "reason": format!("{reason:?}") }).to_string()
        }
    }
}

/// Every account a call loaded, with the slots it read or wrote.
fn accessed_json(state: &revm::state::EvmState) -> Value {
    // An account still cold (a frame's untouched target) was loaded, not
    // accessed: it stays out, unless its storage was.
    json!(state
        .iter()
        .filter(|(_, account)| {
            !account.status.contains(revm::state::AccountStatus::Cold) || !account.storage.is_empty()
        })
        .map(|(address, account)| json!({
            "address": addr_hex(address),
            "storageKeys": account
                .storage
                .keys()
                .map(|k| format!("{:#066x}", k))
                .collect::<Vec<_>>(),
        }))
        .collect::<Vec<_>>())
}

fn frame_env(result: ExecutionResult, gas_used: u64, failure: Option<String>) -> String {
    let mut env: Value = serde_json::from_str(&result_env(result, Vec::new())).unwrap();
    env["gasUsed"] = json!(gas_used);
    if let Some(f) = failure {
        env["failure"] = json!(f);
    }
    env.to_string()
}
