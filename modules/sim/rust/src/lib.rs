mod db;
mod exec;
mod trace;
mod transaction;

pub use exec::Fork;

use wasm_bindgen::prelude::*;

/// Long-lived per-chain fork holding an in-memory `CacheDB`. Fallible methods
/// return a tagged JSON envelope string: `ok` / `value` / `success` / `revert`
/// / `halt` / `misses` / `error` — see `exec.rs`. The TS wrapper resolves
/// `misses` over JSON-RPC, seeds the cache via `insert*`, and retries.
#[wasm_bindgen]
pub struct RevmFork {
    inner: Fork,
}

#[wasm_bindgen]
impl RevmFork {
    #[wasm_bindgen(constructor)]
    pub fn new(chain_id: u64, block_number: u64, base_timestamp: u64, base_fee: u64) -> RevmFork {
        RevmFork {
            inner: Fork::new(chain_id, block_number, base_timestamp, base_fee),
        }
    }

    /// A copy of the fork as it is now. A snapshot is restored by going on
    /// with the copy in the fork's place.
    pub fn copy(&self) -> RevmFork {
        RevmFork {
            inner: self.inner.clone(),
        }
    }

    #[wasm_bindgen(js_name = setBlockHeader)]
    pub fn set_block_header(
        &mut self,
        gas_limit: u64,
        prevrandao: &str,
        excess_blob_gas: u64,
        blob_base_fee: &str,
        slot_number: u64,
    ) -> String {
        self.inner.set_block_header(
            gas_limit,
            prevrandao,
            excess_blob_gas,
            blob_base_fee,
            slot_number,
        )
    }

    #[wasm_bindgen(js_name = setRules)]
    pub fn set_rules(&mut self, spec: &str, default_gas: u64) -> String {
        self.inner.set_rules(spec, default_gas)
    }

    #[wasm_bindgen(js_name = insertAccount)]
    pub fn insert_account(&mut self, addr: &str, balance: &str, nonce: u64, code: &str) -> String {
        self.inner.insert_account(addr, balance, nonce, code)
    }

    #[wasm_bindgen(js_name = insertStorage)]
    pub fn insert_storage(&mut self, addr: &str, slot: &str, value: &str) -> String {
        self.inner.insert_storage(addr, slot, value)
    }

    #[wasm_bindgen(js_name = insertBlockHash)]
    pub fn insert_block_hash(&mut self, number: u64, hash: &str) -> String {
        self.inner.insert_block_hash(number, hash)
    }

    #[wasm_bindgen(js_name = setBalance)]
    pub fn set_balance(&mut self, addr: &str, balance: &str) -> String {
        self.inner.set_balance(addr, balance)
    }

    #[wasm_bindgen(js_name = setCode)]
    pub fn set_code(&mut self, addr: &str, code: &str) -> String {
        self.inner.set_code(addr, code)
    }

    #[wasm_bindgen(js_name = setStorage)]
    pub fn set_storage(&mut self, addr: &str, slot: &str, value: &str) -> String {
        self.inner.set_storage(addr, slot, value)
    }

    /// The block every run from now on is in.
    #[wasm_bindgen(js_name = setBlock)]
    pub fn set_block(&mut self, number: u64, timestamp: u64) {
        self.inner.set_block(number, timestamp)
    }

    #[wasm_bindgen(js_name = setNonce)]
    pub fn set_nonce(&mut self, addr: &str, nonce: u64) -> String {
        self.inner.set_nonce(addr, nonce)
    }

    #[wasm_bindgen(js_name = getBalance)]
    pub fn get_balance(&mut self, addr: &str) -> String {
        self.inner.with_pending(|f| f.get_balance(addr))
    }

    #[wasm_bindgen(js_name = getNonce)]
    pub fn get_nonce(&mut self, addr: &str) -> String {
        self.inner.with_pending(|f| f.get_nonce(addr))
    }

    #[wasm_bindgen(js_name = getCode)]
    pub fn get_code(&mut self, addr: &str) -> String {
        self.inner.with_pending(|f| f.get_code(addr))
    }

    #[wasm_bindgen(js_name = getStorage)]
    pub fn get_storage(&mut self, addr: &str, slot: &str) -> String {
        self.inner.with_pending(|f| f.get_storage(addr, slot))
    }

    pub fn call(&mut self, tx_json: &str) -> String {
        self.inner.with_pending(|f| f.call(tx_json))
    }

    pub fn transact(&mut self, tx_json: &str) -> String {
        self.inner.transact(tx_json)
    }

    // ── one transaction, call by call (`transaction.rs`) ──

    #[wasm_bindgen(js_name = beginTransaction)]
    pub fn begin_transaction(&mut self, origin: &str, to: Option<String>) -> String {
        self.inner.begin_transaction(origin, to.as_deref())
    }

    #[wasm_bindgen(js_name = finishTransaction)]
    pub fn finish_transaction(&mut self) -> String {
        self.inner.finish_transaction()
    }

    #[wasm_bindgen(js_name = discardTransaction)]
    pub fn discard_transaction(&mut self) {
        self.inner.discard_transaction()
    }

    pub fn checkpoint(&mut self) -> String {
        self.inner.checkpoint()
    }

    #[wasm_bindgen(js_name = closeCheckpoint)]
    pub fn close_checkpoint(&mut self, commit: bool) -> String {
        self.inner.close_checkpoint(commit)
    }

    #[wasm_bindgen(js_name = transactionCall)]
    pub fn transaction_call(&mut self, call_json: &str) -> String {
        self.inner.transaction_call(call_json)
    }

    #[wasm_bindgen(js_name = setInTransaction)]
    pub fn set_in_transaction(
        &mut self,
        addr: &str,
        nonce: Option<u64>,
        balance: Option<String>,
    ) -> String {
        self.inner.set_in_transaction(addr, nonce, balance.as_deref())
    }

    #[wasm_bindgen(js_name = isWarm)]
    pub fn is_warm(&self, addr: &str) -> bool {
        self.inner.is_warm(addr)
    }

    pub fn warm(&mut self, addr: &str) -> String {
        self.inner.warm(addr)
    }
}
