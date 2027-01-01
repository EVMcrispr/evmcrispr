use revm::context_interface::{ContextTr, CreateScheme};
use revm::interpreter::{
    CallInputs, CallOutcome, CallScheme, CreateInputs, CreateOutcome, InstructionResult,
    InterpreterResult,
};
use revm::primitives::Bytes;
use revm::Inspector;
use serde_json::{json, Map, Value};

use crate::exec::{addr_hex, bytes_hex, u256_hex};

/// The calls a transaction makes, in the shape of Geth's `callTracer`, which
/// is what a node's `debug_traceCall` answers a fork composer with.
#[derive(Default)]
pub struct CallTracer {
    /// The calls being made, outermost first.
    open: Vec<Map<String, Value>>,
    /// The outermost one, once it ended.
    done: Option<Value>,
}

impl CallTracer {
    /// The transaction's own call, with the others inside it.
    pub fn finish(self) -> Option<Value> {
        self.done
    }

    fn start(&mut self, frame: Value) {
        if let Value::Object(frame) = frame {
            self.open.push(frame);
        }
    }

    fn end(&mut self, result: &InterpreterResult) {
        let Some(mut frame) = self.open.pop() else { return };
        frame.insert("gasUsed".into(), json!(format!("0x{:x}", result.gas.total_gas_spent())));
        let code = result.result;
        if code.is_ok() || code.is_revert() {
            frame.insert("output".into(), json!(bytes_hex(&result.output)));
        }
        if code.is_revert() {
            frame.insert("error".into(), json!("execution reverted"));
        } else if !code.is_ok() {
            frame.insert("error".into(), json!(halt(code)));
        }
        let frame = Value::Object(frame);
        match self.open.last_mut() {
            Some(parent) => {
                let calls = parent.entry("calls").or_insert_with(|| json!([]));
                if let Value::Array(calls) = calls {
                    calls.push(frame);
                }
            }
            None => self.done = Some(frame),
        }
    }
}

fn halt(code: InstructionResult) -> String {
    match code {
        InstructionResult::OutOfGas => "out of gas".to_string(),
        other => format!("{other:?}"),
    }
}

impl<CTX: ContextTr> Inspector<CTX> for CallTracer {
    fn call(&mut self, context: &mut CTX, inputs: &mut CallInputs) -> Option<CallOutcome> {
        let (kind, from) = match inputs.scheme {
            CallScheme::Call => ("CALL", inputs.caller),
            CallScheme::CallCode => ("CALLCODE", inputs.caller),
            // The caller's caller is what the code sees; the one that makes
            // the call is the account it runs on.
            CallScheme::DelegateCall => ("DELEGATECALL", inputs.target_address),
            CallScheme::StaticCall => ("STATICCALL", inputs.caller),
        };
        let input: Bytes = inputs.input.bytes(context);
        let mut frame = json!({
            "type": kind,
            "from": addr_hex(&from),
            "to": addr_hex(&inputs.bytecode_address),
            "input": bytes_hex(&input),
        });
        if kind != "STATICCALL" {
            frame["value"] = json!(u256_hex(inputs.value.get()));
        }
        self.start(frame);
        None
    }

    fn call_end(&mut self, _: &mut CTX, _: &CallInputs, outcome: &mut CallOutcome) {
        self.end(&outcome.result);
    }

    fn create(&mut self, _: &mut CTX, inputs: &mut CreateInputs) -> Option<CreateOutcome> {
        let mut frame = json!({
            "type": "CREATE",
            "from": addr_hex(&inputs.caller()),
            "input": bytes_hex(inputs.init_code()),
            "value": u256_hex(inputs.value()),
        });
        // That of a CREATE depends on a nonce: it is known when it ends.
        if let CreateScheme::Create2 { .. } = inputs.scheme() {
            frame["type"] = json!("CREATE2");
            frame["to"] = json!(addr_hex(&inputs.created_address(0)));
        }
        self.start(frame);
        None
    }

    fn create_end(&mut self, _: &mut CTX, _: &CreateInputs, outcome: &mut CreateOutcome) {
        if let (Some(frame), Some(address)) = (self.open.last_mut(), &outcome.address) {
            frame.insert("to".into(), json!(addr_hex(address)));
        }
        self.end(&outcome.result);
    }
}
