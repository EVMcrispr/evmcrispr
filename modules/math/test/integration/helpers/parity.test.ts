import "../../setup";
import { describeParity } from "@evmcrispr/test-utils/onchain";
import { helpers } from "../../../src/_generated";

/**
 * @math's two faces, compared by value.
 *
 * The array shape is the point here: `@max([1 2 3])` is what the argument
 * description has always promised and what `@max!` has always accepted, but
 * the off-chain face used to reject it — so the form was on-chain-only for no
 * reason a caller could see.
 */

const POOL = "0xb50201558B00496A145fE76f7424749556E326D8";
const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
const SUPPLY = `${WXDAI}::{totalSupply()(uint256)}`;
const DEC = `${WXDAI}::{decimals()(uint8)}`;
const WORDS = `${POOL}::{getReservesList()(uint256[])}`;

describeParity("@math", {
  module: "math [@max @min @absDiff @sqrt @log2 @ln @exp @pow]",
  // lending supplies a ray-scaled operand, which is the shape @pow! refuses.
  preamble: "load lending",
  helpers,
  cases: [
    {
      name: "max of a constant array",
      run: "@max([1 2 3])",
      compile: "@max!([1 2 3])",
    },
    {
      // Constant operands fold at composition time, so the two cases above
      // never reach the chain. These two do: both operands are live reads,
      // so arithCombine's Max/Min really run through Operations.
      name: "max of two live reads",
      run: `@max(${WXDAI}::{totalSupply()(uint256)} ${WXDAI}::{decimals()(uint8)})`,
      compile: `@max!(${WXDAI}::{totalSupply()(uint256)} ${WXDAI}::{decimals()(uint8)})`,
    },
    {
      name: "min of two live reads",
      run: `@min(${WXDAI}::{totalSupply()(uint256)} ${WXDAI}::{decimals()(uint8)})`,
      compile: `@min!(${WXDAI}::{totalSupply()(uint256)} ${WXDAI}::{decimals()(uint8)})`,
    },
    {
      name: "min of a constant array",
      run: "@min([7 3 9])",
      compile: "@min!([7 3 9])",
    },
    // ---- the single-operand functions, over live reads --------------------
    {
      name: "absdiff never underflows, either way round",
      run: `@absDiff(${DEC} ${SUPPLY})`,
      compile: `@absDiff!(${DEC} ${SUPPLY})`,
    },
    {
      name: "absdiff with the larger operand first",
      run: `@absDiff(${SUPPLY} ${DEC})`,
      compile: `@absDiff!(${SUPPLY} ${DEC})`,
    },
    {
      name: "sqrt of a live read",
      run: `@sqrt(${SUPPLY})`,
      compile: `@sqrt!(${SUPPLY})`,
    },
    {
      // The on-chain face takes a whole EXPRESSION; the plain one takes a
      // number, so the product is folded with @num first.
      name: "sqrt of a live product, the geometric-mean shape",
      run: `@sqrt(@num(${SUPPLY} * ${DEC}))`,
      compile: `@sqrt!(${SUPPLY} * ${DEC})`,
    },
    {
      name: "log2 is the bit position, not a logarithm",
      run: `@log2(${SUPPLY})`,
      compile: `@log2!(${SUPPLY})`,
    },
    {
      // Plain fixed-point helpers return raw wads. Compare in the same
      // units as the decoded ! result, including when it folds.
      name: "ln of a constant",
      run: `@num(@ln(2e18) / 1e18)`,
      compile: `@ln!(2e18)`,
      helper: "ln",
    },
    {
      name: "exp of a constant",
      run: `@num(@exp(1e18) / 1e18)`,
      compile: `@exp!(1e18)`,
      helper: "exp",
    },
    {
      // A ray-scaled operand with no unit is refused rather than compounded at
      // a unit the plain face cannot see. Before, the on-chain face silently
      // took 1e27 from the operand's scale while the plain face took 1e18, and
      // the two faces of one expression disagreed by orders of magnitude.
      name: "refuses: a scaled value that does not state its unit",
      run: `@pow(@lending:apy(${WXDAI} supply) 2 1000000000000000000000000000)`,
      compile: `@pow!(@lending:apy!(${WXDAI} supply) 2)`,
      helper: "pow",
      refuses: /would take its unit from the value's own scale/,
    },
    {
      name: "pow compounds with an explicit base",
      run: `@num(@pow(1050000000000000000 10 1000000000000000000) / 1e18)`,
      compile: `@pow!(1050000000000000000 10 1000000000000000000)`,
    },
    {
      // The on-chain face builds an operand list at composition time, so it
      // needs the operands written out. An array a call returns has no form
      // here — unlike @sum!, which folds a words payload.
      name: "refuses: an array a call returns",
      run: `@max(${WORDS})`,
      compile: `@max!(${WORDS})`,
      helper: "max",
      refuses: /needs at least two operands/,
    },
  ],
});
