using System;
using System.Text.Json;
using Nethermind.Core;
using Nethermind.Core.Extensions;
using Nethermind.Logging;
using Nethermind.Serialization.FluentRlp;
using Nethermind.Serialization.Rlp;
using Nethermind.TxPool;
using Nethermind.TxPool.Filters;

var config = new TxPoolConfig();
var gate = new FrameTxVerifyGasFilter(config, LimboLogs.Instance.GetClassLogger<Program>());
while (Console.ReadLine() is string line)
{
    var tx = TxDecoder.Instance.Decode(Bytes.FromHexString(line), RlpBehaviors.SkipTypedWrapping)!;
    if (!tx.Type.SupportsFrames()) throw new ArgumentException("Expected frame transaction");
    TxFilteringState state = default;
    var result = gate.Accept(tx, ref state, TxHandlingOptions.None);
    var reason = result == AcceptTxResult.FrameTxVerifyGasTooHigh ? nameof(AcceptTxResult.FrameTxVerifyGasTooHigh)
        : result == AcceptTxResult.Accepted ? nameof(AcceptTxResult.Accepted)
        : throw new InvalidOperationException(result.ToString());
    Console.WriteLine(JsonSerializer.Serialize(new {
        hash = tx.Hash!.ToString(),
        work = FrameTxValidation.ValidationWorkGas(tx),
        limit = config.FrameTxMaxVerifyGas,
        reason
    }));
}
