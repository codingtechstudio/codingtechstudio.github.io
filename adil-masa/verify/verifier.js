// Adil Masa seal verifier: rebuilds a deal from its revealed seed exactly as the game does (Core/Seal,
// Core/Okey, Core/Okey101, Core/Tavla) and checks the seal. Runs in the browser and in Node (tests).
// Nothing is sent anywhere: all work happens on this device.
(function (root) {
  'use strict';

  function rotl(v, n) { return ((v << n) | (v >>> (32 - n))) >>> 0; }

  // ChaCha20 block stream, key = 32 bytes, nonce = 0, counter from 0 (RFC 8439 block function).
  function ChaCha(key) {
    var s = new Uint32Array(16);
    s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574;
    for (var i = 0; i < 8; i++) s[4 + i] = key[i * 4] | (key[i * 4 + 1] << 8) | (key[i * 4 + 2] << 16) | (key[i * 4 + 3] << 24);
    s[12] = 0; s[13] = 0; s[14] = 0; s[15] = 0;
    this.s = s; this.block = new Uint32Array(16); this.pos = 16;
  }
  ChaCha.prototype.refill = function () {
    var x = new Uint32Array(this.s);
    function q(a, b, c, d) {
      x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl(x[d] ^ x[a], 16);
      x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl(x[b] ^ x[c], 12);
      x[a] = (x[a] + x[b]) >>> 0; x[d] = rotl(x[d] ^ x[a], 8);
      x[c] = (x[c] + x[d]) >>> 0; x[b] = rotl(x[b] ^ x[c], 7);
    }
    for (var i = 0; i < 10; i++) {
      q(0, 4, 8, 12); q(1, 5, 9, 13); q(2, 6, 10, 14); q(3, 7, 11, 15);
      q(0, 5, 10, 15); q(1, 6, 11, 12); q(2, 7, 8, 13); q(3, 4, 9, 14);
    }
    for (var j = 0; j < 16; j++) this.block[j] = (x[j] + this.s[j]) >>> 0;
    this.s[12] = (this.s[12] + 1) >>> 0;
    this.pos = 0;
  };
  ChaCha.prototype.nextUInt32 = function () {
    if (this.pos >= 16) this.refill();
    return this.block[this.pos++];
  };
  ChaCha.prototype.nextInt = function (n) {
    var limit = 0xFFFFFFFF - (0xFFFFFFFF % n) - 1, v;
    do { v = this.nextUInt32(); } while (v > limit);
    return v % n;
  };
  ChaCha.prototype.shuffle = function (a) {
    for (var i = a.length - 1; i > 0; i--) { var j = this.nextInt(i + 1); var t = a[i]; a[i] = a[j]; a[j] = t; }
  };

  function utf8(s) { return new TextEncoder().encode(s); }
  function concat(a, b) { var r = new Uint8Array(a.length + b.length); r.set(a, 0); r.set(b, a.length); return r; }
  function hex(bytes) { return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function fromHex(h) {
    h = (h || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(h)) throw new Error('seed must be 64 hex characters');
    var r = new Uint8Array(32);
    for (var i = 0; i < 32; i++) r[i] = parseInt(h.substr(i * 2, 2), 16);
    return r;
  }

  function sha256(sha, bytes) { return sha(bytes).then(function (d) { return new Uint8Array(d); }); }

  function stream(sha, seed, label) { return sha256(sha, concat(seed, utf8(label))).then(function (k) { return new ChaCha(k); }); }

  // Tiles 0–103: copy·52 + colour·13 + number−1 (R K B Y); 104–105 fake okeys.
  function tileName(id) {
    if (id >= 104) return 'F';
    var k = id % 52;
    return 'RKBY'[Math.floor(k / 13)] + (k % 13 + 1);
  }

  function deal(sha, seed, dealerTiles, otherTiles) {
    return stream(sha, seed, 'deck').then(function (rng) {
      var wall = []; for (var i = 0; i < 106; i++) wall.push(i);
      rng.shuffle(wall);
      var dealer = rng.nextInt(4);
      var ind = wall.length - 1;
      while (wall[ind] >= 104) ind--;
      var indicator = wall[ind]; wall.splice(ind, 1);
      var racks = [[], [], [], []];
      for (var s = 0; s < 4; s++) {
        var seat = (dealer + s) % 4, n = seat === dealer ? dealerTiles : otherTiles;
        racks[seat] = wall.splice(0, n);
      }
      return { dealer: dealer, indicator: indicator, racks: racks, wall: wall };
    });
  }

  function commit(sha, seed, game, tag) { return sha256(sha, concat(seed, utf8(game + '|' + tag))).then(hex); }

  // game: "okey" | "101" | "tavla"; tag: the rules tag the app copies with the seal (e.g. "1/p1i1n2s20").
  function verify(sha, seedHex, game, tag, sealHex) {
    var seed = fromHex(seedHex);
    return commit(sha, seed, game, tag).then(function (c) {
      var out = { commitment: c, matches: !!sealHex && c === sealHex.trim().toLowerCase(), game: game };
      if (game === 'tavla') {
        return stream(sha, seed, 'dice').then(function (rng) {
          out.dice = []; for (var i = 0; i < 40; i++) out.dice.push(rng.nextInt(6) + 1);
          return out;
        });
      }
      return deal(sha, seed, game === '101' ? 22 : 15, game === '101' ? 21 : 14).then(function (d) {
        out.dealer = d.dealer; out.indicator = tileName(d.indicator);
        out.racks = d.racks.map(function (r) { return r.map(tileName); });
        out.wallCount = d.wall.length;
        return out;
      });
    });
  }

  root.AdilMasaVerifier = { verify: verify, tileName: tileName, ChaCha: ChaCha, fromHex: fromHex, hex: hex };
})(typeof window !== 'undefined' ? window : globalThis);
