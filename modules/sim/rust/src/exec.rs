use revm::context::result::{EVMError, ExecutionResult};
use revm::context::{BlockEnv, CfgEnv, TxEnv};
use revm::database::{AccountState, CacheDB};
use revm::primitives::hardfork::SpecId;
use revm::primitives::{hex, Address, Bytes, Log, TxKind, B256, U256};
use revm::state::{AccountInfo, Bytecode};
use revm::{Context, Database, DatabaseCommit, ExecuteEvm, InspectEvm, MainBuilder, MainContext};
use serde::Deserialize;
use std::collections::BTreeMap;
use serde_json::{json, Value};

use revm::context_interface::block::BlobExcessGasAndPrice;
use revm::context_interface::Transaction;
use crate::db::{Miss, MissDb};
use crate::trace::CallTracer;
use crate::transaction::OpenTransaction;

/// The block gas limit before `set_block_header`, and a transaction's gas
/// before `set_rules`.
const BLOCK_GAS_LIMIT: u64 = 30_000_000;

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
    /// EIP-1559 fees, both set or neither: the TS side has resolved and
    /// checked them (`chargedFees`). Without them the transaction is free.
    #[serde(default)]
    max_fee_per_gas: Option<String>,
    #[serde(default)]
    max_priority_fee_per_gas: Option<String>,
    /// Whether the answer has the calls it made (`trace.rs`).
    #[serde(default)]
    trace: bool,
    /// What a call finds in these accounts, for that call only.
    #[serde(default)]
    overrides: BTreeMap<String, Override>,
}

#[derive(Deserialize)]
struct Override {
    #[serde(default)]
    balance: Option<String>,
    #[serde(default)]
    code: Option<String>,
}

/// Plain-Rust fork state; `RevmFork` in lib.rs is the thin wasm-bindgen shell.
/// Every fallible method returns a JSON envelope string — misses are expected
/// control flow, so structured returns beat exceptions (which would poison the
/// wasm instance on panic and lose the miss payload).
#[derive(Clone)]
pub struct Fork {
    pub(crate) db: CacheDB<MissDb>,
    chain_id: u64,
    block_number: u64,
    timestamp: u64,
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
    /// The transaction being run call by call (`transaction.rs`).
    pub(crate) transaction: Option<OpenTransaction>,
}

impl Fork {
    pub fn new(chain_id: u64, block_number: u64, timestamp: u64, base_fee: u64) -> Self {
        let mut db = CacheDB::new(MissDb::default());
        // The handler loads the block beneficiary on every execution. Our block
        // context is synthetic (coinbase = zero), so seed it empty
        // instead of letting every fork pay an upstream fetch for 0x0.
        db.insert_account_info(Address::ZERO, AccountInfo::default());
        Fork {
            db,
            chain_id,
            block_number,
            timestamp,
            base_fee,
            block_gas_limit: BLOCK_GAS_LIMIT,
            prevrandao: B256::ZERO,
            excess_blob_gas: 0,
            blob_base_fee: 1,
            slot_number: 0,
            spec: SpecId::PRAGUE,
            default_gas: BLOCK_GAS_LIMIT,
            transaction: None,
        }
    }

    pub fn set_block(&mut self, number: u64, timestamp: u64) {
        self.block_number = number;
        self.timestamp = timestamp;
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
                self.db.insert_account_info(a, info);
                ok_env()
            }
            Err(m) => miss_env(&m),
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
                self.db.insert_account_info(a, info);
                ok_env()
            }
            Err(m) => miss_env(&m),
        }
    }

    pub fn set_storage(&mut self, addr: &str, slot: &str, value: &str) -> String {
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

    pub fn get_nonce(&mut self, addr: &str) -> String {
        match parse_addr(addr) {
            Ok(a) => match self.db.basic(a) {
                Ok(info) => value_env(&format!("0x{:x}", info.map(|i| i.nonce).unwrap_or_default())),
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
        if tx.overrides.is_empty() {
            return self.run(tx_env, &tx, commit);
        }
        if commit {
            return error_env("a transaction cannot override accounts");
        }
        // Put back after the call, whatever it gave. What it fetched stays:
        // only the accounts' own data was replaced.
        let mut replaced = Vec::new();
        let mut env = None;
        for (addr, over) in &tx.overrides {
            match self.override_account(addr, over) {
                Ok(before) => replaced.push(before),
                Err(e) => {
                    env = Some(e);
                    break;
                }
            }
        }
        let env = env.unwrap_or_else(|| self.run(tx_env, &tx, false));
        for (address, info, state) in replaced.into_iter().rev() {
            if let Some(account) = self.db.cache.accounts.get_mut(&address) {
                account.info = info;
                account.account_state = state;
            }
        }
        env
    }

    /// Gives an account another balance or code, and returns what it had, or
    /// the envelope that says why not.
    fn override_account(
        &mut self,
        addr: &str,
        over: &Override,
    ) -> Result<(Address, AccountInfo, AccountState), String> {
        let address = parse_addr(addr).map_err(|e| error_env(&e))?;
        let before = self.db.basic(address).map_err(|m| miss_env(&m))?.unwrap_or_default();
        let state = self
            .db
            .cache
            .accounts
            .get(&address)
            .map(|a| a.account_state.clone())
            .unwrap_or_default();
        let mut info = before.clone();
        if let Some(balance) = &over.balance {
            info.balance = parse_u256(balance).map_err(|e| error_env(&e))?;
        }
        if let Some(code) = &over.code {
            let (bytecode, hash) = build_bytecode(code).map_err(|e| error_env(&e))?;
            info.code = Some(bytecode);
            info.code_hash = hash;
        }
        self.db.insert_account_info(address, info);
        Ok((address, before, state))
    }

    fn run(&mut self, tx_env: TxEnv, tx: &TxJson, commit: bool) -> String {
        // No blanket `Database for &mut T` in revm 42, so hand the CacheDB to the
        // EVM by value and take it back out of the context afterwards.
        // A transaction that gives fees is held to the base fee and pays
        // them; one that gives none runs free, at a zero gas price.
        let mut cfg = self.cfg_env();
        cfg.disable_base_fee = tx.max_fee_per_gas.is_none();
        let db = std::mem::replace(&mut self.db, CacheDB::new(MissDb::default()));
        db.db.record(true);
        let context = Context::mainnet().with_db(db).with_cfg(cfg).with_block(self.block_env());
        let (res, trace);
        if tx.trace {
            let mut evm = context.build_mainnet_with_inspector(CallTracer::default());
            res = evm.inspect_tx(tx_env.clone());
            trace = evm.inspector.finish();
            self.db = evm.ctx.journaled_state.database;
        } else {
            let mut evm = context.build_mainnet();
            res = evm.transact(tx_env.clone());
            trace = None;
            self.db = evm.ctx.journaled_state.database;
        }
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
                // One that fails is in its block all the same: what is left
                // of it is its sender's nonce and the fee.
                if commit {
                    let gas_used = out.result.tx_gas_used();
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
                    self.db.commit(out.state);
                }
                result_env(out.result, changes, trace)
            }
            Err(EVMError::Database(m)) => miss_env(&m),
            Err(e) => error_env(&format!("{e:?}")),
        }
    }

    /// Remove from the cache what a recording run's empty answers put there:
    /// an account that missed was cached as not existing, a slot as zero, a
    /// block hash as zero. None of them was cached before the run, or it
    /// would not have missed.
    pub(crate) fn forget(&mut self, misses: &[Miss]) {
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
        // The TS side has checked the one a transaction gives. A cold caller
        // is missed during execution, and the run made again.
        let nonce = self
            .db
            .cache
            .accounts
            .get(&caller)
            .map(|a| a.info.nonce)
            .unwrap_or(0);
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

    pub(crate) fn cfg_env(&self) -> CfgEnv {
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

    pub(crate) fn block_env(&self) -> BlockEnv {
        BlockEnv {
            number: U256::from(self.block_number),
            beneficiary: Address::ZERO,
            timestamp: U256::from(self.timestamp),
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

pub(crate) fn parse_addr(s: &str) -> Result<Address, String> {
    s.parse::<Address>().map_err(|e| format!("invalid address {s}: {e}"))
}

pub(crate) fn parse_u256(s: &str) -> Result<U256, String> {
    let stripped = s.strip_prefix("0x").unwrap_or(s);
    if stripped.is_empty() {
        return Ok(U256::ZERO);
    }
    U256::from_str_radix(stripped, 16).map_err(|e| format!("invalid hex quantity {s}: {e}"))
}

fn parse_b256(s: &str) -> Result<B256, String> {
    s.parse::<B256>().map_err(|e| format!("invalid hash {s}: {e}"))
}

pub(crate) fn parse_bytes(s: &str) -> Result<Bytes, String> {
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

pub(crate) fn u256_hex(v: U256) -> String {
    format!("0x{v:x}")
}

pub(crate) fn bytes_hex(b: &Bytes) -> String {
    hex::encode_prefixed(b)
}

pub(crate) fn addr_hex(a: &Address) -> String {
    format!("{a:?}")
}

pub(crate) fn ok_env() -> String {
    json!({ "kind": "ok" }).to_string()
}

fn value_env(v: &str) -> String {
    json!({ "kind": "value", "value": v }).to_string()
}

pub(crate) fn error_env(message: &str) -> String {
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

pub(crate) fn misses_env(misses: &[Miss]) -> String {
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

pub(crate) fn logs_json(logs: &[Log]) -> Vec<Value> {
    logs.iter()
        .map(|l| {
            json!({
                "address": addr_hex(&l.address),
                "topics": l.data.topics().iter().map(|t| format!("{t:?}")).collect::<Vec<_>>(),
                "data": bytes_hex(&l.data.data),
            })
        })
        .collect()
}

fn result_env(
    result: ExecutionResult,
    balance_changes: Vec<Value>,
    trace: Option<Value>,
) -> String {
    let mut env = match result {
        ExecutionResult::Success { gas, logs, output, .. } => {
            json!({
                "kind": "success",
                "contractAddress": output.address().map(addr_hex),
                "returnData": bytes_hex(output.data()),
                "gasUsed": gas.tx_gas_used(),
                "logs": logs_json(&logs),
                "balanceChanges": balance_changes,
            })
        }
        ExecutionResult::Revert { output, gas, .. } => json!({
            "kind": "revert",
            "revertData": bytes_hex(&output),
            "gasUsed": gas.tx_gas_used(),
            "balanceChanges": balance_changes,
        }),
        ExecutionResult::Halt { reason, gas, .. } => json!({
            "kind": "halt",
            "reason": format!("{reason:?}"),
            "gasUsed": gas.tx_gas_used(),
            "balanceChanges": balance_changes,
        }),
    };
    if let Some(trace) = trace {
        env["trace"] = trace;
    }
    env.to_string()
}
