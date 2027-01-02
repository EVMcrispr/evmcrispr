//! One transaction whose calls the host makes one at a time.
//!
//! Revm keeps what a transaction's frames share (transient storage, warm
//! addresses and slots, original values, created contracts) in its journal,
//! so the open transaction is that journal: each call runs on it, and a host
//! checkpoint is one of its own. The fork's database is written when the
//! transaction ends.

use revm::context::journal::JournalInner;
use revm::context::result::EVMError;
use revm::context::{Cfg, ContextTr, JournalEntry, LocalContextTr, TxEnv};
use revm::context_interface::journaled_state::account::JournaledAccountTr;
use revm::context_interface::journaled_state::JournalCheckpoint;
use revm::database::CacheDB;
use revm::handler::{pre_execution, FrameResult, Handler, MainnetContext, MainnetHandler};
use revm::interpreter::interpreter_action::FrameInit;
use revm::interpreter::{
    CallInput, CallInputs, CallScheme, CallValue, FrameInput, InstructionResult, SharedMemory,
};
use revm::primitives::{Address, Log};
use revm::state::Bytecode;
use revm::{Context, DatabaseCommit, MainBuilder, MainContext, MainnetEvm};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::db::{Miss, MissDb};
use crate::exec::{
    bytes_hex, error_env, logs_json, misses_env, ok_env, parse_addr, parse_bytes, parse_u256, Fork,
};

/// A call the transaction makes, below its own frame: what a contract the
/// transaction called would make.
const CALL_DEPTH: usize = 1;

type Evm = MainnetEvm<MainnetContext<CacheDB<MissDb>>>;
type Error = EVMError<Miss>;

#[derive(Clone)]
pub struct OpenTransaction {
    origin: Address,
    journal: JournalInner<JournalEntry>,
    checkpoints: Vec<JournalCheckpoint>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CallJson {
    from: String,
    to: String,
    /// Whose code runs as `to`'s own: a delegatecall.
    code_address: Option<String>,
    data: String,
    value: String,
    gas: String,
    is_static: bool,
}

impl CallJson {
    fn inputs(&self) -> Result<CallInputs, String> {
        let target = parse_addr(&self.to)?;
        let value = parse_u256(&self.value)?;
        let delegated = self.code_address.as_deref().map(parse_addr).transpose()?;
        Ok(CallInputs {
            input: CallInput::Bytes(parse_bytes(&self.data)?),
            gas_limit: parse_u256(&self.gas)?.saturating_to(),
            target_address: target,
            bytecode_address: delegated.unwrap_or(target),
            known_bytecode: Default::default(),
            caller: parse_addr(&self.from)?,
            value: match delegated {
                Some(_) => CallValue::Apparent(value),
                None => CallValue::Transfer(value),
            },
            scheme: match delegated {
                Some(_) => CallScheme::DelegateCall,
                None => CallScheme::Call,
            },
            is_static: self.is_static,
            return_memory_offset: 0..0,
            reservoir: 0,
            charged_new_account_state_gas: false,
        })
    }
}

/// Turns what stopped a method, an envelope already, into its answer.
fn answer(result: Result<String, String>) -> String {
    result.unwrap_or_else(|env| env)
}

impl Fork {
    /// Opens the transaction `origin` sends to `to`, with the sender, the
    /// recipient, the coinbase and the precompiles warm.
    pub fn begin_transaction(&mut self, origin: &str, to: Option<&str>) -> String {
        answer((|| {
            let origin = parse_addr(origin).map_err(|e| error_env(&e))?;
            let to = to.map(parse_addr).transpose().map_err(|e| error_env(&e))?;
            let (_, journal) = self.with_journal(origin, None, |evm| {
                pre_execution::load_accounts::<_, Error>(evm)?;
                for address in std::iter::once(origin).chain(to) {
                    load_warm(evm, address)?;
                }
                Ok(())
            })?;
            self.transaction = Some(OpenTransaction {
                origin,
                journal,
                checkpoints: Vec::new(),
            });
            Ok(ok_env())
        })())
    }

    /// Ends the transaction and writes what it changed.
    pub fn finish_transaction(&mut self) -> String {
        let Some(mut open) = self.transaction.take() else {
            return error_env("no transaction is open");
        };
        self.db.commit(final_state(&mut open.journal));
        ok_env()
    }

    /// Ends the transaction with nothing written.
    pub fn discard_transaction(&mut self) {
        self.transaction = None;
    }

    pub fn checkpoint(&mut self) -> String {
        let Some(open) = &mut self.transaction else {
            return error_env("no transaction is open");
        };
        open.checkpoints.push(open.journal.checkpoint());
        ok_env()
    }

    pub fn close_checkpoint(&mut self, commit: bool) -> String {
        let Some((open, checkpoint)) = self
            .transaction
            .as_mut()
            .and_then(|open| open.checkpoints.pop().map(|c| (open, c)))
        else {
            return error_env("no checkpoint is open");
        };
        if commit {
            open.journal.checkpoint_commit();
        } else {
            open.journal.checkpoint_revert(checkpoint);
        }
        ok_env()
    }

    pub fn is_warm(&self, address: &str) -> bool {
        let (Some(open), Ok(address)) = (&self.transaction, parse_addr(address)) else {
            return false;
        };
        open.journal.warm_addresses.is_warm(&address)
            || open
                .journal
                .state
                .get(&address)
                .is_some_and(|a| !a.is_cold_transaction_id(open.journal.transaction_id))
    }

    pub fn warm(&mut self, address: &str) -> String {
        answer((|| {
            let address = parse_addr(address).map_err(|e| error_env(&e))?;
            self.in_transaction(|evm| load_warm(evm, address).map(|_| ()))?;
            Ok(ok_env())
        })())
    }

    /// Sets an account's nonce or balance as part of the transaction,
    /// leaving it as warm as it was.
    pub fn set_in_transaction(
        &mut self,
        address: &str,
        nonce: Option<u64>,
        balance: Option<&str>,
    ) -> String {
        answer((|| {
            let address = parse_addr(address).map_err(|e| error_env(&e))?;
            let balance = balance.map(parse_u256).transpose().map_err(|e| error_env(&e))?;
            self.in_transaction(|evm| {
                let journal = &mut evm.ctx.journaled_state;
                let mut account = journal
                    .inner
                    .load_account_mut(&mut journal.database, address)?;
                if let Some(nonce) = nonce {
                    account.data.set_nonce(nonce);
                }
                if let Some(balance) = balance {
                    account.data.set_balance(balance);
                }
                if account.is_cold {
                    account.data.unsafe_mark_cold();
                }
                Ok(())
            })?;
            Ok(ok_env())
        })())
    }

    /// Runs one call of the transaction. A call that fails undoes its own
    /// changes only, as a frame does.
    pub fn transaction_call(&mut self, call_json: &str) -> String {
        answer((|| {
            let mut inputs = serde_json::from_str::<CallJson>(call_json)
                .map_err(|e| format!("invalid call json: {e}"))
                .and_then(|call| call.inputs())
                .map_err(|e| error_env(&e))?;
            let gas_limit = inputs.gas_limit;
            let (result, logs) = self.in_transaction(|evm| {
                // Warm before the call starts: one that fails leaves them so.
                load_warm(evm, inputs.caller)?;
                let mut code = load_warm(evm, inputs.target_address)?;
                if inputs.bytecode_address != inputs.target_address {
                    code = load_warm(evm, inputs.bytecode_address)?;
                }
                if let Some(delegate) = code.1.eip7702_address() {
                    code = load_warm(evm, delegate)?;
                }
                inputs.known_bytecode = code;
                let logs = evm.ctx.journaled_state.logs.len();
                let mut memory =
                    SharedMemory::new_with_buffer(evm.ctx.local().shared_memory_buffer().clone());
                memory.set_memory_limit(evm.ctx.cfg().memory_limit());
                let result = MainnetHandler::<Evm, Error, _>::default().run_exec_loop(
                    evm,
                    FrameInit {
                        depth: CALL_DEPTH,
                        memory,
                        frame_input: FrameInput::Call(Box::new(inputs)),
                    },
                )?;
                Ok((result, evm.ctx.journaled_state.logs[logs..].to_vec()))
            })?;
            Ok(call_env(result, gas_limit, &logs))
        })())
    }

    /// Runs `read` on the fork as the open transaction has it so far.
    pub fn with_pending<T>(&mut self, read: impl FnOnce(&mut Self) -> T) -> T {
        let Some(open) = &self.transaction else {
            return read(self);
        };
        let state = final_state(&mut open.journal.clone());
        let written: Vec<_> = state
            .iter()
            .filter(|(_, account)| account.is_touched())
            .map(|(a, _)| (*a, self.db.cache.accounts.get(a).cloned()))
            .collect();
        self.db.commit(state);
        let result = read(self);
        for (address, before) in written {
            match before {
                Some(account) => self.db.cache.accounts.insert(address, account),
                None => self.db.cache.accounts.remove(&address),
            };
        }
        result
    }

    /// Runs `run` on the open transaction's journal, kept when it met no
    /// cold state. Otherwise the answer is what to fetch before trying again.
    fn in_transaction<T>(
        &mut self,
        run: impl FnOnce(&mut Evm) -> Result<T, Error>,
    ) -> Result<T, String> {
        let Some(open) = &self.transaction else {
            return Err(error_env("no transaction is open"));
        };
        let (origin, journal) = (open.origin, open.journal.clone());
        let (result, journal) = self.with_journal(origin, Some(journal), run)?;
        if let Some(open) = &mut self.transaction {
            open.journal = journal;
        }
        Ok(result)
    }

    fn with_journal<T>(
        &mut self,
        origin: Address,
        journal: Option<JournalInner<JournalEntry>>,
        run: impl FnOnce(&mut Evm) -> Result<T, Error>,
    ) -> Result<(T, JournalInner<JournalEntry>), String> {
        let mut cfg = self.cfg_env();
        // A call has the value it sends, or fails: none is made up.
        cfg.disable_balance_check = false;
        let db = std::mem::replace(&mut self.db, CacheDB::new(MissDb::default()));
        db.db.record(true);
        let mut evm = Context::mainnet()
            .with_db(db)
            .with_cfg(cfg)
            .with_block(self.block_env())
            .with_tx(TxEnv {
                caller: origin,
                ..Default::default()
            })
            .build_mainnet();
        if let Some(journal) = journal {
            evm.ctx.journaled_state.inner = journal;
        }
        let result = run(&mut evm);
        let after = evm.ctx.journaled_state;
        self.db = after.database;
        self.db.db.record(false);
        let misses = self.db.db.take_misses();
        if !misses.is_empty() {
            self.forget(&misses);
            return Err(misses_env(&misses));
        }
        match result {
            Ok(result) => Ok((result, after.inner)),
            Err(EVMError::Database(miss)) => Err(misses_env(&[miss])),
            Err(e) => Err(error_env(&format!("{e:?}"))),
        }
    }
}

/// Loads an account with its code, warm from here on.
fn load_warm(
    evm: &mut Evm,
    address: Address,
) -> Result<(revm::primitives::B256, Bytecode), Error> {
    let journal = &mut evm.ctx.journaled_state;
    let account = journal.inner.load_code(&mut journal.database, address)?;
    let info = &account.data.info;
    Ok((info.code_hash, info.code.clone().unwrap_or_default()))
}

/// The state a transaction leaves, as its end settles it.
fn final_state(journal: &mut JournalInner<JournalEntry>) -> revm::state::EvmState {
    // Settles the accounts that destroyed themselves (EIP-8246).
    journal.take_logs();
    journal.finalize()
}

fn call_env(mut result: FrameResult, gas_limit: u64, logs: &[Log]) -> String {
    let how = result.instruction_result();
    // What the calling frame would do with this one's gas.
    let gas = result.gas_mut();
    if !how.is_ok() {
        gas.rollback_state_gas();
    }
    if how.is_halt() {
        gas.spend_all();
    }
    let used = gas_limit - gas.remaining();
    let refund = gas.refunded();
    let data = bytes_hex(result.output().data());
    let mut env: Value = if how.is_ok() {
        json!({
            "kind": "success",
            "returnData": data,
            "gasRefund": refund,
            "logs": logs_json(logs),
        })
    } else if how == InstructionResult::Revert {
        json!({ "kind": "revert", "revertData": data })
    } else {
        json!({ "kind": "halt", "reason": format!("{how:?}") })
    };
    env["gasUsed"] = json!(used);
    env.to_string()
}
