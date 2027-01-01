"""One disposable Devnet 0 PQ identity per private test directory."""
import json
from pathlib import Path
import sys
import py_lean_pq as pq

if pq.__version__ != "0.23.0-beta.3" or pq.PROTOCOL_VERSION != 6:
    raise RuntimeError("Expected py-lean-pq==0.23.0b3")
req = json.load(sys.stdin)
op = req["op"]
if op == "verify":
    try:
        pq.sphincs_verify(*(bytes.fromhex(req[k][2:]) for k in ("key", "message", "signature")))
        result = True
    except pq.LeanPqError:
        result = False
else:
    signer = pq.SphincsSecretKey.from_seed((Path(sys.argv[1]) / "pq.seed").read_bytes())
    if op == "key":
        result = "0x" + signer.public_key.hex()
    elif op == "sign":
        msg = bytes.fromhex(req["message"][2:])
        if len(msg) != 36 or msg[-4:] != bytes(4):
            raise ValueError("Invalid message")
        result = "0x" + signer.sign(msg).hex()
    else:
        raise ValueError("Unknown request")
json.dump(result, sys.stdout)
