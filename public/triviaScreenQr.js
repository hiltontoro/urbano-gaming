// TRIVIA-PRESENTATION-INTEGRATION-001 — a small QR Code encoder (ISO/IEC 18004), so that the room's address never leaves the
// computer to become an image. Byte mode, error correction level M, versions 1–10 (up to 213 bytes). matrix(text) returns
// rows of booleans (true: dark), without the quiet zone.
(function (root) {
  "use strict";

  // per version, level M: error-correction codewords per block, then [blocks, data codewords per block] groups
  var BLOCKS = [
    null,
    [10, [[1, 16]]],
    [16, [[1, 28]]],
    [26, [[1, 44]]],
    [18, [[2, 32]]],
    [24, [[2, 43]]],
    [16, [[4, 27]]],
    [18, [[4, 31]]],
    [22, [[2, 38], [2, 39]]],
    [22, [[3, 36], [2, 37]]],
    [26, [[4, 43], [1, 44]]],
  ];
  var ALIGNMENT = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  var dataCodewords = function (version) {
    return BLOCKS[version][1].reduce(function (sum, group) { return sum + group[0] * group[1]; }, 0);
  };

  function versionFor(length) {
    for (var v = 1; v < BLOCKS.length; v++) {
      var countBits = v < 10 ? 8 : 16;
      if (4 + countBits + length * 8 <= dataCodewords(v) * 8) return v;
    }
    throw new Error("The text is too long for this encoder.");
  }

  /** The data codewords: byte mode, length, bytes, terminator and padding. */
  function codewordsOf(bytes, version) {
    var bits = [];
    var push = function (value, length) {
      for (var i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };
    push(4, 4);
    push(bytes.length, version < 10 ? 8 : 16);
    bytes.forEach(function (b) { push(b, 8); });
    var capacity = dataCodewords(version) * 8;
    push(0, Math.min(4, capacity - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    var out = [];
    for (var i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(""), 2));
    for (var pad = 0; out.length < capacity / 8; pad++) out.push(pad % 2 === 0 ? 0xec : 0x11);
    return out;
  }

  // ---- Reed-Solomon over GF(2^8), polynomial 0x11D ---------------------------------------------------------------------------
  function multiply(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function divisorOf(degree) {
    var result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    var rootValue = 1;
    for (var i = 0; i < degree; i++) {
      for (var j = 0; j < degree; j++) {
        result[j] = multiply(result[j], rootValue);
        if (j + 1 < degree) result[j] ^= result[j + 1];
      }
      rootValue = multiply(rootValue, 2);
    }
    return result;
  }
  function remainderOf(data, divisor) {
    var result = new Array(divisor.length).fill(0);
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coefficient, i) { result[i] ^= multiply(coefficient, factor); });
    });
    return result;
  }

  /** Blocks of data and their error correction, interleaved as the symbol stores them. */
  function interleaved(data, version) {
    var ecLength = BLOCKS[version][0];
    var divisor = divisorOf(ecLength);
    var blocks = [];
    var at = 0;
    BLOCKS[version][1].forEach(function (group) {
      for (var n = 0; n < group[0]; n++) {
        var block = data.slice(at, at + group[1]);
        at += group[1];
        blocks.push({ data: block, ec: remainderOf(block, divisor) });
      }
    });
    var out = [];
    var longest = Math.max.apply(null, blocks.map(function (b) { return b.data.length; }));
    for (var i = 0; i < longest; i++) blocks.forEach(function (b) { if (i < b.data.length) out.push(b.data[i]); });
    for (var j = 0; j < ecLength; j++) blocks.forEach(function (b) { out.push(b.ec[j]); });
    return out;
  }

  // ---- the symbol -----------------------------------------------------------------------------------------------------------
  function symbol(version) {
    var size = 17 + 4 * version;
    var grid = [];
    var fixed = [];
    for (var y = 0; y < size; y++) {
      grid.push(new Array(size).fill(false));
      fixed.push(new Array(size).fill(false));
    }
    var set = function (x, y2, dark) {
      grid[y2][x] = dark;
      fixed[y2][x] = true;
    };
    for (var t = 0; t < size; t++) {
      set(6, t, t % 2 === 0);
      set(t, 6, t % 2 === 0);
    }
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (centre) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var x = centre[0] + dx;
          var y3 = centre[1] + dy;
          var distance = Math.max(Math.abs(dx), Math.abs(dy));
          if (x >= 0 && x < size && y3 >= 0 && y3 < size) set(x, y3, distance !== 2 && distance !== 4);
        }
      }
    });
    var positions = ALIGNMENT[version];
    var last = positions.length - 1;
    positions.forEach(function (cy, i) {
      positions.forEach(function (cx, j) {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    if (version >= 7) {
      var rem = version;
      for (var k = 0; k < 12; k++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      var bits = (version << 12) | rem;
      for (var m = 0; m < 18; m++) {
        var dark = ((bits >>> m) & 1) !== 0;
        var a = size - 11 + (m % 3);
        var b = Math.floor(m / 3);
        set(a, b, dark);
        set(b, a, dark);
      }
    }
    return { size: size, grid: grid, fixed: fixed, set: set };
  }

  /** Both copies of the format bits for level M (formatBits 0) and one mask. */
  function format(sym, mask) {
    var data = mask;
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    var bits = ((data << 10) | rem) ^ 0x5412;
    var bit = function (n) { return ((bits >>> n) & 1) !== 0; };
    var size = sym.size;
    for (var a = 0; a <= 5; a++) sym.set(8, a, bit(a));
    sym.set(8, 7, bit(6));
    sym.set(8, 8, bit(7));
    sym.set(7, 8, bit(8));
    for (var b = 9; b < 15; b++) sym.set(14 - b, 8, bit(b));
    for (var c = 0; c < 8; c++) sym.set(size - 1 - c, 8, bit(c));
    for (var d = 8; d < 15; d++) sym.set(8, size - 15 + d, bit(d));
    sym.set(8, size - 8, true);
  }

  function place(sym, codewords) {
    var size = sym.size;
    var i = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vertical = 0; vertical < size; vertical++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vertical : vertical;
          if (!sym.fixed[y][x] && i < codewords.length * 8) {
            sym.grid[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }
  }

  var MASKS = [
    function (x, y) { return (x + y) % 2 === 0; },
    function (x, y) { return y % 2 === 0; },
    function (x) { return x % 3 === 0; },
    function (x, y) { return (x + y) % 3 === 0; },
    function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
    function (x, y) { return ((x * y) % 2) + ((x * y) % 3) === 0; },
    function (x, y) { return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; },
    function (x, y) { return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; },
  ];

  function applyMask(sym, mask) {
    for (var y = 0; y < sym.size; y++) {
      for (var x = 0; x < sym.size; x++) if (!sym.fixed[y][x] && MASKS[mask](x, y)) sym.grid[y][x] = !sym.grid[y][x];
    }
  }

  /** The four penalty rules of the standard; the mask with the lowest total is used. */
  function penalty(grid) {
    var size = grid.length;
    var total = 0;
    var dark = 0;
    var lines = [];
    for (var y = 0; y < size; y++) {
      var row = "";
      var column = "";
      for (var x = 0; x < size; x++) {
        row += grid[y][x] ? "1" : "0";
        column += grid[x][y] ? "1" : "0";
        if (grid[y][x]) dark++;
      }
      lines.push(row, column);
    }
    lines.forEach(function (line) {
      (line.match(/0{5,}|1{5,}/g) || []).forEach(function (run) { total += 3 + run.length - 5; });
      var padded = "0000" + line + "0000";
      for (var i = 0; i + 11 <= padded.length; i++) {
        var window = padded.slice(i, i + 11);
        if (window === "10111010000" || window === "00001011101") total += 40;
      }
    });
    for (var r = 0; r + 1 < size; r++) {
      for (var c = 0; c + 1 < size; c++) {
        var v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) total += 3;
      }
    }
    total += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
    return total;
  }

  function matrix(text) {
    var bytes = Array.from(new TextEncoder().encode(String(text)));
    var version = versionFor(bytes.length);
    var codewords = interleaved(codewordsOf(bytes, version), version);
    var best = null;
    for (var mask = 0; mask < 8; mask++) {
      var sym = symbol(version);
      format(sym, mask);
      place(sym, codewords);
      applyMask(sym, mask);
      var score = penalty(sym.grid);
      if (best === null || score < best.score) best = { score: score, grid: sym.grid };
    }
    return best.grid;
  }

  root.TriviaScreenQr = { matrix: matrix };
})(typeof window !== "undefined" ? window : globalThis);
