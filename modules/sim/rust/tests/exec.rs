use revm::primitives::Address;
use revm_sim::Fork;
use serde_json::Value;

const CHAIN_ID: u64 = 100;
const BLOCK: u64 = 45_900_000;
const TS: u64 = 1_700_000_000;
/// Every fork here has a base fee: a transaction that gives no fee still
/// runs free on it.
const BASE_FEE: u64 = 7_000_000_000;

const ALICE: &str = "0x1000000000000000000000000000000000000001";
const BOB: &str = "0x1000000000000000000000000000000000000002";
const CONTRACT: &str = "0x1000000000000000000000000000000000000003";

const ONE_ETH: &str = "0xde0b6b3a7640000";

// Init code deploying a 10-byte runtime that returns 42.
const INITCODE: &str = "0x600a600c600039600a6000f3602a60005260206000f3";
const RUNTIME: &str = "0x602a60005260206000f3";

fn fork() -> Fork {
    Fork::new(CHAIN_ID, BLOCK, TS, BASE_FEE)
}

fn parse(env: String) -> Value {
    serde_json::from_str(&env).expect("envelope is valid JSON")
}

fn tx(from: &str, to: &str, data: &str) -> String {
    format!(r#"{{"from":"{from}","to":"{to}","data":"{data}"}}"#)
}

fn seed_eoa(f: &mut Fork, addr: &str, balance: &str) {
    let env = parse(f.insert_account(addr, balance, 0, "0x"));
    assert_eq!(env["kind"], "ok", "{env}");
}

fn seed_contract(f: &mut Fork, addr: &str, code: &str) {
    let env = parse(f.insert_account(addr, "0x0", 1, code));
    assert_eq!(env["kind"], "ok", "{env}");
}

#[test]
fn rejects_retired_frame_schedule_before_transfer() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    seed_eoa(&mut f, BOB, "0x0");
    let call = serde_json::json!({
        "from": ALICE, "to": BOB, "value": "0x1", "gas": "0x186a0",
        "isStatic": false, "schedule": "hegota", "stateGas": "0x40000"
    });
    let env = parse(f.frame_call(&call.to_string(), &mut |_| unreachable!()));
    assert_eq!(env["kind"], "error", "{env}");
    assert_eq!(parse(f.get_balance(ALICE))["value"], ONE_ETH);
    assert_eq!(parse(f.get_balance(BOB))["value"], "0x0");
}

#[test]
fn transfer_commits_balance_and_nonce() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    seed_eoa(&mut f, BOB, "0x0");

    let tx_json = format!(
        r#"{{"from":"{ALICE}","to":"{BOB}","value":"0x6f05b59d3b20000"}}"# // 0.5 ETH
    );
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");

    let alice = parse(f.get_balance(ALICE));
    let bob = parse(f.get_balance(BOB));
    assert_eq!(alice["value"], "0x6f05b59d3b20000");
    assert_eq!(bob["value"], "0x6f05b59d3b20000");

    // Nonce bumped: a second identical transfer succeeds and the journal used
    // the cached nonce (observable via a second successful commit).
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");
    let alice = parse(f.get_balance(ALICE));
    assert_eq!(alice["value"], "0x0");
}

#[test]
fn revert_returns_revert_data() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // PUSH1 0x42 PUSH1 0 MSTORE PUSH1 32 PUSH1 0 REVERT
    seed_contract(&mut f, CONTRACT, "0x604260005260206000fd");

    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "revert", "{env}");
    let data = env["revertData"].as_str().unwrap();
    assert!(data.ends_with("42"), "revert data carries memory: {data}");
    assert_eq!(data.len(), 2 + 64);
}

#[test]
fn create_deploys_at_account_nonce() {
    let mut f = fork();
    let env = parse(f.insert_account(ALICE, ONE_ETH, 5, "0x"));
    assert_eq!(env["kind"], "ok", "{env}");
    let created = ALICE.parse::<Address>().unwrap().create(5);
    // Seed the target so the CREATE collision check doesn't miss.
    seed_eoa(&mut f, &format!("{created:?}"), "0x0");

    let tx_json = format!(r#"{{"from":"{ALICE}","data":"{INITCODE}"}}"#);
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");
    assert_eq!(parse(f.get_code(&format!("{created:?}")))["value"], RUNTIME);
}

#[test]
fn create_honors_explicit_nonce_override() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH); // account nonce 0
    let alice = ALICE.parse::<Address>().unwrap();
    let created = alice.create(9);
    seed_eoa(&mut f, &format!("{created:?}"), "0x0");

    let tx_json = format!(r#"{{"from":"{ALICE}","data":"{INITCODE}","nonce":"0x9"}}"#);
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");
    assert_eq!(parse(f.get_code(&format!("{created:?}")))["value"], RUNTIME);

    // The override becomes the account nonce: the next CREATE without an
    // override continues from 10.
    let next = alice.create(10);
    seed_eoa(&mut f, &format!("{next:?}"), "0x0");
    let tx_json = format!(r#"{{"from":"{ALICE}","data":"{INITCODE}"}}"#);
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");
    assert_eq!(parse(f.get_code(&format!("{next:?}")))["value"], RUNTIME);
}

#[test]
fn cold_caller_raises_account_miss() {
    let mut f = fork();
    let env = parse(f.transact(&tx(ALICE, BOB, "0x")));
    assert_eq!(env["kind"], "misses", "{env}");
    assert_eq!(env["misses"][0]["type"], "account");
    assert_eq!(
        env["misses"][0]["address"].as_str().unwrap().to_lowercase(),
        ALICE
    );
}

#[test]
fn cold_storage_raises_storage_miss_then_converges() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // PUSH1 0 SLOAD PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN
    seed_contract(&mut f, CONTRACT, "0x60005460005260206000f3");

    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "misses", "{env}");
    assert_eq!(env["misses"][0]["type"], "storage");
    assert_eq!(env["misses"][0]["slot"], "0x0");

    let env = parse(f.insert_storage(CONTRACT, "0x0", "0xab"));
    assert_eq!(env["kind"], "ok", "{env}");

    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    assert!(env["returnData"].as_str().unwrap().ends_with("ab"));
}

#[test]
fn blockhash_miss_and_resolution() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // PUSH1 1 NUMBER SUB BLOCKHASH PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN
    seed_contract(&mut f, CONTRACT, "0x600143034060005260206000f3");

    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "misses", "{env}");
    assert_eq!(env["misses"][0]["type"], "blockhash");
    assert_eq!(env["misses"][0]["number"], BLOCK - 1);

    let hash = format!("0x{}", "11".repeat(32));
    let env = parse(f.insert_block_hash(BLOCK - 1, &hash));
    assert_eq!(env["kind"], "ok", "{env}");

    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    assert_eq!(env["returnData"].as_str().unwrap(), hash);
}

#[test]
fn eip7702_delegation_designator_executes_target_code() {
    let mut f = fork();
    let target = CONTRACT;
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // Target: PUSH1 0x2a PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN
    seed_contract(&mut f, target, "0x602a60005260206000f3");

    // Delegate ALICE to the target, as the batched-action path does.
    let designator = format!("0xef0100{}", &target[2..]);
    let env = parse(f.set_code(ALICE, &designator));
    assert_eq!(env["kind"], "ok", "{env}");

    // A call to ALICE now executes the delegated code.
    let env = parse(f.transact(&tx(BOB, ALICE, "0x")));
    // BOB is cold — seed and retry (mirrors the TS replay loop).
    assert_eq!(env["kind"], "misses", "{env}");
    seed_eoa(&mut f, BOB, ONE_ETH);
    let env = parse(f.transact(&tx(BOB, ALICE, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    assert!(env["returnData"].as_str().unwrap().ends_with("2a"));
}

#[test]
fn call_does_not_commit_but_transact_does() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // PUSH1 1 PUSH1 0 SSTORE STOP
    seed_contract(&mut f, CONTRACT, "0x600160005500");

    // Cold slot 0 read by SSTORE accounting — resolve the miss first.
    let env = parse(f.call(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "misses", "{env}");
    let env = parse(f.insert_storage(CONTRACT, "0x0", "0x0"));
    assert_eq!(env["kind"], "ok", "{env}");

    let env = parse(f.call(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    let stored = parse(f.get_storage(CONTRACT, "0x0"));
    assert_eq!(stored["value"], "0x0", "call must not persist state");

    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    let stored = parse(f.get_storage(CONTRACT, "0x0"));
    assert_eq!(stored["value"], "0x1", "transact must persist state");
}

#[test]
fn cheatcodes_mutate_cached_state() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, "0x0");

    let env = parse(f.set_balance(ALICE, ONE_ETH));
    assert_eq!(env["kind"], "ok", "{env}");
    assert_eq!(parse(f.get_balance(ALICE))["value"], ONE_ETH);

    let env = parse(f.set_code(ALICE, "0x6000"));
    assert_eq!(env["kind"], "ok", "{env}");
    assert_eq!(parse(f.get_code(ALICE))["value"], "0x6000");

    // set_balance on a cold account misses (needs upstream nonce/code first).
    let env = parse(f.set_balance(BOB, ONE_ETH));
    assert_eq!(env["kind"], "misses", "{env}");
}

#[test]
fn mine_and_increase_time_shift_block_context() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // TIMESTAMP PUSH1 0 MSTORE NUMBER PUSH1 32 MSTORE PUSH1 64 PUSH1 0 RETURN
    seed_contract(&mut f, CONTRACT, "0x426000524360205260406000f3");

    assert_eq!(f.block_number(), BLOCK);
    f.mine(3);
    f.increase_time(3600);
    assert_eq!(f.block_number(), BLOCK + 3);

    let env = parse(f.call(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    let data = env["returnData"].as_str().unwrap();
    let ts = u64::from_str_radix(&data[2..66], 16).unwrap();
    let num = u64::from_str_radix(&data[66..130], 16).unwrap();
    assert_eq!(ts, TS + 3600);
    assert_eq!(num, BLOCK + 3);
}

#[test]
fn malformed_inputs_return_error_envelopes() {
    let mut f = fork();
    assert_eq!(parse(f.transact("not json"))["kind"], "error");
    assert_eq!(parse(f.transact(r#"{"from":"0xzz"}"#))["kind"], "error");
    assert_eq!(parse(f.insert_account("0x123", "0x0", 0, "0x"))["kind"], "error");
    assert_eq!(parse(f.get_balance("bogus"))["kind"], "error");
}

#[test]
fn balance_changes_follow_value_into_internal_calls() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    seed_eoa(&mut f, BOB, "0x0");
    // Forwards its call value to BOB, whom the transaction never names:
    // CALL(gas, BOB, callvalue, 0, 0, 0, 0); STOP.
    let code = format!("0x60006000600060003473{}5af100", &BOB[2..]);
    seed_contract(&mut f, CONTRACT, &code);

    let tx_json = format!(
        r#"{{"from":"{ALICE}","to":"{CONTRACT}","value":"0x6f05b59d3b20000"}}"# // 0.5 ETH
    );
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");
    let mut changes: Vec<(String, String, String)> = env["balanceChanges"]
        .as_array()
        .expect("balanceChanges")
        .iter()
        .map(|c| {
            (
                c["address"].as_str().unwrap().to_lowercase(),
                c["before"].as_str().unwrap().to_string(),
                c["after"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    changes.sort();
    // The contract passed the value on: its balance did not change.
    assert_eq!(
        changes,
        vec![
            (ALICE.to_string(), ONE_ETH.to_string(), "0x6f05b59d3b20000".to_string()),
            (BOB.to_string(), "0x0".to_string(), "0x6f05b59d3b20000".to_string()),
        ]
    );
}

// Reads storage slots 0..600 of itself and returns their sum.
const SLOAD_600: &str = "0x600060005b80548201915060010180610258116004575060005260206000f3";

#[test]
fn one_pass_reports_every_cold_read_it_reaches() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    seed_contract(&mut f, CONTRACT, SLOAD_600);

    // Failing fast, this took 600 replays: one per slot.
    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "misses", "{env}");
    let misses = env["misses"].as_array().unwrap();
    assert_eq!(misses.len(), 600);
    assert!(misses.iter().all(|m| m["type"] == "storage"));

    // The empty answers it ran on are not kept: the slots are still cold.
    let cold = parse(f.get_storage(CONTRACT, "0x5"));
    assert_eq!(cold["kind"], "misses", "{cold}");

    for i in 0..600u32 {
        let slot = format!("0x{i:x}");
        let env = parse(f.insert_storage(CONTRACT, &slot, "0x1"));
        assert_eq!(env["kind"], "ok", "{env}");
    }
    let env = parse(f.transact(&tx(ALICE, CONTRACT, "0x")));
    assert_eq!(env["kind"], "success", "{env}");
    // 600 slots of 1 each, computed on the real values.
    assert_eq!(
        env["returnData"],
        "0x0000000000000000000000000000000000000000000000000000000000000258"
    );
}

#[test]
fn a_missed_account_is_not_kept_as_missing() {
    let mut f = fork();
    // The caller itself is cold: the run reports it and keeps nothing.
    let env = parse(f.transact(&tx(ALICE, BOB, "0x")));
    assert_eq!(env["kind"], "misses", "{env}");
    let missed: Vec<&str> = env["misses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["address"].as_str().unwrap())
        .collect();
    assert!(missed.contains(&ALICE) || missed.iter().any(|a| a.eq_ignore_ascii_case(ALICE)));
    let cold = parse(f.get_balance(ALICE));
    assert_eq!(cold["kind"], "misses", "{cold}");
}

fn balance(f: &mut Fork, addr: &str) -> u128 {
    let env = parse(f.get_balance(addr));
    u128::from_str_radix(env["value"].as_str().unwrap().trim_start_matches("0x"), 16).unwrap()
}

#[test]
fn a_transaction_with_fees_pays_its_gas_used_at_base_fee_plus_tip() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    seed_eoa(&mut f, BOB, "0x0");
    let tip: u128 = 2_000_000_000;
    // The max fee is above base fee + tip: the price is base fee + tip.
    let tx_json = format!(
        r#"{{"from":"{ALICE}","to":"{BOB}","value":"0x1","maxFeePerGas":"{:#x}","maxPriorityFeePerGas":"{tip:#x}"}}"#,
        100_000_000_000u128
    );
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "success", "{env}");
    let gas = env["gasUsed"].as_u64().unwrap() as u128;
    assert_eq!(gas, 21_000);
    let price = BASE_FEE as u128 + tip;
    assert_eq!(balance(&mut f, ALICE), 1_000_000_000_000_000_000 - 1 - gas * price);
    assert_eq!(balance(&mut f, BOB), 1);
    // No block producer is paid: the fork's coinbase is the zero address.
    assert_eq!(balance(&mut f, "0x0000000000000000000000000000000000000000"), 0);
}

#[test]
fn a_sender_that_cannot_pay_the_fee_is_refused_and_nothing_is_committed() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, "0x1000");
    seed_eoa(&mut f, BOB, "0x0");
    let tx_json = format!(
        r#"{{"from":"{ALICE}","to":"{BOB}","value":"0x1","maxFeePerGas":"{BASE_FEE:#x}","maxPriorityFeePerGas":"0x0"}}"#
    );
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "unpaidFee", "{env}");
    assert_eq!(env["fee"], format!("{:#x}", 21_000u128 * BASE_FEE as u128));
    assert_eq!(env["balance"], "0xfff");
    assert_eq!(balance(&mut f, ALICE), 0x1000);
    assert_eq!(balance(&mut f, BOB), 0);
}

#[test]
fn a_max_fee_below_the_base_fee_is_refused() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    let tx_json = format!(
        r#"{{"from":"{ALICE}","to":"{BOB}","maxFeePerGas":"{:#x}","maxPriorityFeePerGas":"0x0"}}"#,
        BASE_FEE - 1
    );
    let env = parse(f.transact(&tx_json));
    assert_eq!(env["kind"], "error", "{env}");
}

#[test]
fn state_changes_since_the_trace_started_are_net_and_sorted() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    seed_eoa(&mut f, BOB, "0x0");
    // Stores calldata word 0 at slot 0.
    seed_contract(&mut f, CONTRACT, "0x5f355f5500");
    assert_eq!(parse(f.insert_storage(CONTRACT, "0x0", "0x0"))["kind"], "ok");
    f.start_trace();
    let send = format!(r#"{{"from":"{ALICE}","to":"{BOB}","value":"0x4"}}"#);
    assert_eq!(parse(f.transact(&send))["kind"], "success");
    for word in ["01", "02"] {
        let tx_json = tx(ALICE, CONTRACT, &format!("0x{:0>64}", word));
        assert_eq!(parse(f.transact(&tx_json))["kind"], "success");
    }
    let changes = parse(f.state_changes());
    assert_eq!(changes["kind"], "value", "{changes}");
    let v = &changes["value"];
    let balances = v["balances"].as_array().unwrap();
    assert_eq!(balances.len(), 2, "{v}");
    // Ascending by address: ALICE (…01) before BOB (…02).
    assert_eq!(balances[0]["address"], ALICE.to_lowercase());
    assert_eq!(balances[0]["before"], ONE_ETH);
    assert_eq!(balances[1]["address"], BOB.to_lowercase());
    assert_eq!(balances[1]["after"], "0x4");
    let slots = v["slots"].as_array().unwrap();
    assert_eq!(slots.len(), 1, "{v}");
    assert_eq!(slots[0]["address"], CONTRACT.to_lowercase());
    assert_eq!(slots[0]["before"], "0x0");
    assert_eq!(slots[0]["after"], "0x2");
    assert_eq!(v["codes"].as_array().unwrap().len(), 0);
}

#[test]
fn a_slot_first_read_inside_a_reverted_checkpoint_is_not_reported_changed() {
    let mut f = fork();
    seed_eoa(&mut f, ALICE, ONE_ETH);
    // Stores calldata word 1 at the slot calldata word 0 names.
    seed_contract(&mut f, CONTRACT, "0x6020355f355500");
    assert_eq!(parse(f.insert_storage(CONTRACT, "0x64", "0x0"))["kind"], "ok");
    f.start_trace();
    f.checkpoint();
    f.checkpoint();
    let store = |slot: &str, value: &str| {
        tx(ALICE, CONTRACT, &format!("0x{:0>64}{:0>64}", slot, value))
    };
    // Slot 100 first: the account's snapshot is taken here, without slot 0.
    assert_eq!(parse(f.transact(&store("64", "1")))["kind"], "success");
    // Slot 0 is not cached yet: a miss, answered with its upstream value.
    assert_eq!(parse(f.transact(&store("0", "2")))["kind"], "misses");
    assert_eq!(parse(f.insert_storage(CONTRACT, "0x0", "0x5"))["kind"], "ok");
    assert_eq!(parse(f.transact(&store("0", "2")))["kind"], "success");
    assert_eq!(parse(f.revert_checkpoint())["kind"], "ok");
    let changes = parse(f.state_changes());
    assert_eq!(changes["value"]["slots"], serde_json::json!([]), "{changes}");
}
