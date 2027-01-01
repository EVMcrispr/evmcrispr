"""One request on stdin. Public test vectors only, never use these keys for funds."""

import json
import sys

import py_lean_pq as pq


def unhex(value):
    return bytes.fromhex(value.removeprefix("0x"))


def handle(request):
    if pq.__version__ != "0.23.0-beta.3" or pq.PROTOCOL_VERSION != 6:
        raise RuntimeError("The fixtures require py-lean-pq==0.23.0b3")
    op = request["op"]
    if op == "verify":
        try:
            pq.sphincs_verify(unhex(request["publicKey"]), unhex(request["message"]),
                              unhex(request["signature"]))
        except pq.LeanPqError:
            return False
        return True
    # ethereum/lean-sphincs e03316d, evm/test/LeanSphincs.t.sol python_key0 and python_key1.
    seed = {"primary": 9, "other": 7}[request["fixture"]]
    signer = pq.SphincsSecretKey.from_seed(bytes([seed]) * 32)
    if op == "publicKey":
        return "0x" + signer.public_key.hex()
    if op == "sign":
        return "0x" + signer.sign(unhex(request["message"])).hex()
    raise ValueError("Unknown fixture operation")


if __name__ == "__main__":
    json.dump(handle(json.load(sys.stdin)), sys.stdout)
