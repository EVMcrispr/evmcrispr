"""Run signed transactions on one disposable Bogota block, including all deployments."""

import json
import sys
from dataclasses import replace
from pathlib import Path

from ethereum.crypto.hash import Hash40, keccak256, shake256
from ethereum.exceptions import NonceMismatchError
from ethereum.forks.bogota import fork, transactions
from ethereum.forks.bogota.block_access_lists import BlockAccessListBuilder
from ethereum.forks.bogota.exceptions import FrameTransactionExecutionError
from ethereum.forks.bogota.state_tracker import BlockState
from ethereum.forks.bogota.transactions import frame_transaction as ft
from ethereum.forks.bogota.utils.address import compute_contract_address, to_address_masked
from ethereum.forks.bogota.vm import BlockEnvironment, BlockOutput
from ethereum.forks.bogota.vm.instructions import frame
from ethereum.merkle_patricia_trie import trie_get
from ethereum.state import Address, Account, EMPTY_ACCOUNT, EMPTY_CODE_HASH
from ethereum.trace import OpStart, set_evm_trace
from ethereum_rlp import rlp
from ethereum_rlp.exceptions import DecodingError
from ethereum_types.bytes import Bytes, Bytes32
from ethereum_types.numeric import U64, U256, Uint


def unhex(value):
    return Bytes.fromhex(value[2:])


def check_vectors():
    path = Path(__file__).parents[4] / "packages/viem-frames/test/fixtures/transaction-hash-vectors.json"
    for vector in json.loads(path.read_text()):
        raw = unhex(vector["rawTransaction"])
        try:
            tx = transactions.decode_transaction(raw)
        except DecodingError:
            assert vector.get("validTransaction") is False, vector["name"]
            continue
        assert vector.get("validTransaction") is not False, vector["name"]
        wide = ft.compute_frame_signature_hash_40(tx)
        assert wide == unhex(vector["wideSigHash"]), vector["name"]
        assert transactions.get_transaction_hash(raw) == unhex(vector["txHash"]), vector["name"]


def elide(frame):
    if frame.mode != ft.FrameMode.PROOF or int(frame.flags) & 0x40:
        return frame
    end = ft.claim_length(frame.data)
    suffix = (len(frame.data) - end).to_bytes(4, "big")
    return replace(frame, flags=Uint(0x40), data=frame.data[:end] + suffix)


def wide_hash(tx):
    elided = replace(tx, frames=tuple(map(elide, tx.frames)))
    return Hash40(shake256(b"\x06" + rlp.encode(elided), Hash40.LENGTH))


def has_claim(tx, digest, verifier, query):
    try:
        if ft.claim_length(query) != len(query):
            return False
    except ft.InvalidFrameError:
        return False
    return ft.proves_claim(tx, digest, verifier, ft.resolve_claim(query, digest))


def use_pinned_draft():
    frame.proves_claim = has_claim
    ft.compute_frame_signature_hash_40 = wide_hash
    transactions.compute_frame_transaction_hash = ft.compute_frame_signature_hash


class Empty:
    def get_account_optional(self, address):
        return None

    def get_storage(self, address, key):
        return U256(0)

    def get_code(self, code_hash):
        assert code_hash == EMPTY_CODE_HASH
        return b""


def address(value):
    return Address(unhex(value))


def block(plan):
    state = BlockState(Empty())
    # Fund the CREATE address before deployment. The helper has no receive function.
    for field in ("owner", "helper"):
        state.account_writes[address(plan[field])] = Account(Uint(0), U256(10**22), EMPTY_CODE_HASH)
    zero = Bytes32(bytes(32))
    return BlockEnvironment(
        chain_id=U64(31337), state=state, block_gas_limit=Uint(200_000_000),
        block_hashes=[], coinbase=Address(bytes([68]) * 20), number=Uint(1),
        base_fee_per_gas=Uint(1), time=U256(1_800_000_000), prev_randao=zero,
        excess_blob_gas=U64(0), parent_beacon_block_root=zero,
        block_access_list_builder=BlockAccessListBuilder(), slot_number=U64(0),
    )


def process(env, output, tx):
    index = Uint(len(output.receipt_keys))
    fork.process_transaction(env, output, tx, index)
    return rlp.decode(trie_get(output.receipts_trie, rlp.encode(index))[1:])


# EIP-8141 public validation rules for a PROOF + self_verify prefix only.
CALLS = {0xF1, 0xF2, 0xF4, 0xFA}
BANNED = {
    0x31, 0x3A, 0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x47, 0x48, 0x4A, 0x4B,
    0x55, 0x5D, 0xF0, 0xF5, 0xF6, 0xF7, 0xFE, 0xFF,
}


def check_prefix(state, tx, frames, trace, route):
    proof, verify = tx.frames[:2]
    sender = tx.sender
    pq = plan.get("pq")
    validator = address((pq or plan)["validator"])
    verifier = 0x81A3 if pq else 0x81A1
    if pq:
        assert int(proof.gas_limits.execution) == 21_300
        assert int(verify.gas_limits.execution) <= 78_700
        assert proof.data[:70] == b"\x24\x20" + unhex(pq["key"]) + bytes(32)
        assert len(proof.data) == 70 + 5646
    helper = compute_contract_address(sender, Uint(1))
    reader = compute_contract_address(validator, Uint(1))
    names = {sender: "sender", validator: "validator", helper: "account-ops", reader: "claim-ops"}
    assert (proof.mode, proof.flags, int.from_bytes(proof.to)) == (3, 0, verifier)
    assert (verify.mode, verify.flags, ft.resolve_frame_target(tx, verify)) == (1, 3, sender)
    assert all(f.mode != 1 for f in tx.frames[2:])
    budget = sum(int(f.gas_limits.execution) for f in tx.frames[:2])
    used = sum(int.from_bytes(f[1][0]) for f in frames[:2])
    assert 0 < used <= budget <= 100_000
    assert sum(int(f.gas_limits.state) for f in tx.frames[:2]) <= 500_000
    print(f"  proof {verifier:#x} + VERIFY 0x{sender.hex()} gas {used}/{budget}")
    # validatorConfig[validator] is a dynamic bytes value at mapping slot 2.
    config = keccak256(validator.rjust(32, b"\0") + (2).to_bytes(32))
    key = keccak256(config)
    reads, calls = {}, []
    for i, (op, caller, operand) in enumerate(trace):
        assert op.value not in BANNED, op
        if op.value == 0xB4:
            assert caller == reader
            print(f"  claim-ops HASCLAIM {verifier:#x}")
        if op.value == 0x5A:
            assert trace[i + 1][1] == caller and trace[i + 1][0].value in CALLS
        if op.value in CALLS or op.value in {0x3B, 0x3C, 0x3F}:
            target = to_address_masked(operand)
            code = state.code_writes[state.account_writes[target].code_hash]
            assert code and not code.startswith(b"\xef\x01\x00")
            print(f"  {names[caller]} {op.name} {names[target]} 0x{target.hex()}")
            calls.append((op.name, target))
        if op.value in {0x54, 0x5C}:
            assert caller == sender and op.value == 0x54
            slot = operand.to_be_bytes32()
            reads[slot] = int(state.storage_writes[sender].get(slot, 0))
            print(f"  sender SLOAD 0x{slot.hex()} = {hex(reads[slot])}")
    expected = unhex(pq["key"]) if pq else address(plan["owner"]).rjust(32, b"\0")
    assert reads[config] == len(expected) * 2 + 1
    for i in range(0, len(expected), 32):
        slot = (int.from_bytes(key) + i // 32).to_bytes(32)
        assert reads[slot] == int.from_bytes(expected[i:i + 32].ljust(32, b"\0"))
    assert reads[bytes(32)] == route
    assert ("STATICCALL", validator) in calls and ("STATICCALL", reader) in calls
    assert ("STATICCALL", sender) in calls and ("STATICCALL", helper) in calls
    assert ("DELEGATECALL", helper) in calls
    assert {op.value for op, _, _ in trace} >= {0xAA, 0xB0, 0xB3, 0xB4}
    print("  sender APPROVE 3")


def run(env, output, case, upstream=False):
    print(case["label"], flush=True)
    raw = unhex(case["raw"])
    tx = transactions.decode_transaction(raw)
    assert ft.compute_frame_signature_hash(tx) == unhex(case["hash"])
    if not upstream:
        assert transactions.get_transaction_hash(raw) == unhex(case["hash"])
    accounts = env.state.account_writes
    before = accounts.copy()
    storage_before = {addr: slots.copy() for addr, slots in env.state.storage_writes.items()}
    receiver = address(plan["receiver"])
    cumulative = int(output.cumulative_gas_used)
    approvals, errors, claims, trace = [], [], [], []
    sponsored = not upstream and plan.get("sponsored")
    if sponsored:
        verify = [ft.resolve_frame_target(tx, f) for f in tx.frames if f.mode == ft.FrameMode.VERIFY]
        assert len(verify) == 2 and verify[0] == tx.sender
        first, second = (ft.resolve_frame_target(tx, f) for f in tx.frames if f.mode == ft.FrameMode.SENDER)
    attempts, validators, reverted = [], [], []

    if case.get("pqClaim"):
        verifier = 0x81A3
        claim = b"\x24\x20" + unhex(plan["pq"]["key"]) + bytes(32)
    else:
        verifier = 0x81A1
        claim = b"\x20\x20" + address(plan["owner"]).rjust(32, b"\0") + bytes(32)

    def expected_claim(index):
        if "claimKeys" not in case:
            return verifier, claim
        key = unhex(case["claimKeys"][index])
        if len(key) == 20:
            return 0x81A1, b"\x20\x20" + key.rjust(32, b"\0") + bytes(32)
        assert len(key) == 36
        return 0x81A3, b"\x24\x20" + key + bytes(32)

    def observe(evm, event):
        if not isinstance(event, OpStart):
            return
        op = event.op.value
        if "trace" in case and evm.tx_env.frame_context.current_frame_index < Uint(2):
            assert evm.is_static
            arg = evm.stack[-2] if op in CALLS else evm.stack[-1] if evm.stack else None
            trace.append((event.op, evm.current_target, arg))
        if sponsored and op == 0xFA and to_address_masked(evm.stack[-2]) == address(plan["validator"]):
            validators.append("0x" + evm.current_target.hex())
        if op == 0xAA:
            caller = evm.current_target
            assert caller == (verify[len(approvals)] if sponsored else tx.sender)
            assert evm.code_address == compute_contract_address(caller, Uint(1))
            approvals.append(int(evm.stack[-3]))
            attempts.append({"account": "0x" + caller.hex(), "scope": approvals[-1]})
        if op == 0xB4:
            target, query = expected_claim(len(claims))
            assert evm.is_static
            assert list(map(int, evm.stack[-3:])) == [len(query), 0, target]
            assert bytes(evm.memory[:len(query)]) == query
            claims.append(query)
        if op == 0xFD:
            reverted.append("0x" + evm.current_target.hex())
            size, start = map(int, evm.stack[-2:])
            errors.append(bytes(evm.memory[start:start + size])[:4])

    evidence = None
    set_evm_trace(observe)
    try:
        receipt = process(env, output, tx)
    except (FrameTransactionExecutionError, NonceMismatchError) as error:
        assert str(error) == case.get("reject"), error
        assert accounts == before and output.cumulative_gas_used == cumulative
        assert env.state.storage_writes == storage_before
    else:
        cumulative_after, payer, frames = receipt
        status = [int.from_bytes(f[0]) for f in frames]
        assert status == case.get("status"), (status, errors)
        if "trace" in case:
            check_prefix(env.state, tx, frames, trace, case["trace"])
        # One wei base fee and one wei tip. The receipt includes any refund.
        gas = int.from_bytes(cumulative_after) - cumulative
        if not sponsored:
            assert payer == tx.sender
            assert accounts[payer].nonce == before[payer].nonce + Uint(1)
            sent = case.get("transferred", 0)
            assert int(before[payer].balance) - int(accounts[payer].balance) == 2 * gas + sent
            if plan.get("pq"):
                print(f"  {case['hash']} payer 0x{payer.hex()} gas {gas} status {status}")
            received = int(accounts.get(receiver, EMPTY_ACCOUNT).balance)
            assert received - int(before.get(receiver, EMPTY_ACCOUNT).balance) == sent
        evidence = {
            "payer": "0x" + payer.hex(), "gas": gas,
            "frames": [
                {"status": int.from_bytes(status), "execution": int.from_bytes(usage[0]),
                 "state": int.from_bytes(usage[1]), "logs": len(logs)}
                for status, usage, logs in frames
            ],
        }
    assert approvals == case["approvals"], approvals
    expected = [keccak256((name + "()").encode())[:4] if name else b"" for name in case.get("errors", [])]
    assert errors == expected, errors
    if "claimKeys" in case:
        assert len(claims) == len(case["claimKeys"])
    if upstream or "trace" in case:
        assert claims == [claim]
    if "claims" in case:
        assert len(claims) == case["claims"]
    if sponsored:
        def delta(addr):
            previous = before.get(addr, EMPTY_ACCOUNT)
            current = accounts.get(addr, EMPTY_ACCOUNT)
            return {"address": "0x" + addr.hex(),
                    "balanceWei": int(current.balance) - int(previous.balance),
                    "nonce": int(current.nonce) - int(previous.nonce)}

        if case.get("reject") == "VERIFY frame failed":
            assert reverted == ["0x" + verify[len(approvals)].hex()]
        assert validators == [a["account"] for a in attempts] + reverted
        evidence = {
            **(evidence or {"reject": case["reject"]}),
            "hash": case["hash"], "approvals": attempts, "reverted": reverted,
            "validator": plan["validator"], "validatorCallsFrom": validators,
            "claimQueries": len(claims),
            "deltas": {
                "sender": delta(tx.sender), "payer": delta(verify[1]),
                "first": delta(first), "second": delta(second),
            },
        }
    return evidence


if not __debug__:
    raise RuntimeError("Python assertions must be enabled")
# Reserve stdout for machine-readable receipts only during cross-client checks.
compare = "--compare" in sys.argv
if compare:
    sys.stdout = sys.stderr
plan = json.load(sys.stdin)
env, output = block(plan), BlockOutput()
for data in plan["setup"]:
    tx = transactions.decode_transaction(unhex(data))
    assert process(env, output, tx)[0] == b"\x01"
# Check both direct deployments against the review before processing sponsored frames.
for pin in plan.get("authorities", []):
    for key in ("account", "validator"):
        parent = address(pin[key])
        helper = compute_contract_address(parent, Uint(1))
        assert env.state.account_writes[parent].code_hash == unhex(pin[key + "CodeHash"])
        assert env.state.account_writes[helper].code_hash == unhex(pin[key + "HelperCodeHash"])
    account = address(pin["account"])
    assert env.state.account_writes[account].nonce == 2
    slots = env.state.storage_writes[account]
    config = keccak256(address(pin["validator"]).rjust(32, b"\0") + (2).to_bytes(32))
    expected = unhex(pin["config"])
    assert slots[config] == len(expected) * 2 + 1
    start = int.from_bytes(keccak256(config))
    for i in range(0, len(expected), 32):
        assert slots.get((start + i // 32).to_bytes(32), 0) == int.from_bytes(expected[i:i + 32])
run(env, output, plan["upstream"], upstream=True)
use_pinned_draft()
check_vectors()
receipts = [run(env, output, case) for case in plan["tests"]]
if compare:
    json.dump(receipts, sys.__stdout__)
print(len(plan["tests"]), "draft cases passed")
