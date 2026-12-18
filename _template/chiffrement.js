/* chiffrement.js — déchiffrement AES-256-GCM d'une carte r1 protégée par code.
 *
 * Enveloppe publiée (data.json) :
 *   { v: 2, chiffre: "AES-256-GCM", kdf: "PBKDF2-HMAC-SHA256",
 *     iterations: 150000, sel: b64(16 o), iv: b64(12 o),
 *     donnees: b64(chiffré), tag: b64(16 o) }
 *
 * WebCrypto (crypto.subtle) est utilisé quand il existe ; sinon repli JavaScript pur
 * (SHA-256, HMAC, PBKDF2, AES-256, GCM) — vrai chiffrement, pas un brouillage.
 * Aucune dépendance, aucun réseau. Le code n'est jamais stocké : seule la clé dérivée
 * (32 octets) peut l'être par verrou.js dans creationStorage.
 */
(function (global) {
  'use strict';

  var ITER_MIN = 10000;
  var ITER_MAX = 1000000;
  var SEL_LEN = 16;
  var IV_LEN = 12;
  var TAG_LEN = 16;

  var R1Chiffrement = {
    VERSION: 2,
    // Mis à true par les essais pour éprouver le repli sans WebCrypto.
    repliSeulement: false
  };

  // --- base64 et UTF-8 -----------------------------------------------------

  function b64Encode(bytes) {
    var s = '';
    var n = bytes.length;
    for (var i = 0; i < n; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(n, i + 0x8000)));
    }
    return btoa(s);
  }

  function b64Decode(str) {
    var bin;
    try { bin = atob(String(str || '')); } catch (e) { throw new Error('enveloppe illisible'); }
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var s = unescape(encodeURIComponent(str));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }

  // --- SHA-256 (JavaScript pur) --------------------------------------------

  var K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  var IV256 = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  var W256 = new Uint32Array(64);

  function sha256Block(state, block, off) {
    var i, t1, t2;
    for (i = 0; i < 16; i++) {
      W256[i] = ((block[off + i * 4] << 24) | (block[off + i * 4 + 1] << 16) |
                 (block[off + i * 4 + 2] << 8) | block[off + i * 4 + 3]) >>> 0;
    }
    for (i = 16; i < 64; i++) {
      var w15 = W256[i - 15], w2 = W256[i - 2];
      var s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
      var s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
      W256[i] = (W256[i - 16] + s0 + W256[i - 7] + s1) >>> 0;
    }
    var a = state[0], b = state[1], c = state[2], d = state[3];
    var e = state[4], f = state[5], g = state[6], h = state[7];
    for (i = 0; i < 64; i++) {
      var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      var ch = ((e & f) ^ (~e & g)) >>> 0;
      t1 = (h + S1 + ch + K256[i] + W256[i]) >>> 0;
      var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }

  function sha256(data) {
    var state = new Uint32Array(IV256);
    var len = data.length;
    var full = len - (len % 64);
    var i;
    for (i = 0; i < full; i += 64) sha256Block(state, data, i);
    var rest = len - full;
    var tail = new Uint8Array(rest < 56 ? 64 : 128);
    tail.set(data.subarray(full, len), 0);
    tail[rest] = 0x80;
    var bitsHi = Math.floor(len / 0x20000000);
    var bitsLo = (len * 8) >>> 0;
    var p = tail.length - 8;
    tail[p] = (bitsHi >>> 24) & 255; tail[p + 1] = (bitsHi >>> 16) & 255;
    tail[p + 2] = (bitsHi >>> 8) & 255; tail[p + 3] = bitsHi & 255;
    tail[p + 4] = (bitsLo >>> 24) & 255; tail[p + 5] = (bitsLo >>> 16) & 255;
    tail[p + 6] = (bitsLo >>> 8) & 255; tail[p + 7] = bitsLo & 255;
    for (i = 0; i < tail.length; i += 64) sha256Block(state, tail, i);
    var out = new Uint8Array(32);
    for (i = 0; i < 8; i++) {
      out[i * 4] = (state[i] >>> 24) & 255;
      out[i * 4 + 1] = (state[i] >>> 16) & 255;
      out[i * 4 + 2] = (state[i] >>> 8) & 255;
      out[i * 4 + 3] = state[i] & 255;
    }
    return out;
  }

  function wordsToBytes(state) {
    var out = new Uint8Array(32);
    for (var i = 0; i < 8; i++) {
      out[i * 4] = (state[i] >>> 24) & 255;
      out[i * 4 + 1] = (state[i] >>> 16) & 255;
      out[i * 4 + 2] = (state[i] >>> 8) & 255;
      out[i * 4 + 3] = state[i] & 255;
    }
    return out;
  }

  // Base HMAC-SHA256 : état après le bloc ipad/opad, puis un message court (≤ 55 o).
  function hmacBase(keyBytes, padByte) {
    var kb = new Uint8Array(64);
    if (keyBytes.length > 64) kb.set(sha256(keyBytes)); else kb.set(keyBytes);
    var blk = new Uint8Array(64);
    for (var i = 0; i < 64; i++) blk[i] = kb[i] ^ padByte;
    var st = new Uint32Array(IV256);
    sha256Block(st, blk, 0);
    return st;
  }

  function hmacTail(innerBase, outerBase, msg) {
    // message total = 64 (ipad) + msg.length ; msg.length ≤ 55
    var b2 = new Uint8Array(64);
    b2.set(msg, 0);
    b2[msg.length] = 0x80;
    var bits = (64 + msg.length) * 8;
    b2[56] = 0; b2[57] = 0; b2[58] = 0; b2[59] = 0;
    b2[60] = (bits >>> 24) & 255; b2[61] = (bits >>> 16) & 255;
    b2[62] = (bits >>> 8) & 255; b2[63] = bits & 255;
    var ist = new Uint32Array(innerBase);
    sha256Block(ist, b2, 0);
    var ih = wordsToBytes(ist);
    var b3 = new Uint8Array(64);
    b3.set(ih, 0);
    b3[32] = 0x80;
    // 64 + 32 octets = 768 bits (0x300)
    b3[56] = 0; b3[57] = 0; b3[58] = 0; b3[59] = 0;
    b3[60] = 0; b3[61] = 0; b3[62] = 0x03; b3[63] = 0x00;
    var ost = new Uint32Array(outerBase);
    sha256Block(ost, b3, 0);
    return wordsToBytes(ost);
  }

  function pbkdf2Sha256Js(passwordBytes, saltBytes, iterations, dkLen) {
    var innerBase = hmacBase(passwordBytes, 0x36);
    var outerBase = hmacBase(passwordBytes, 0x5c);
    var blocks = Math.ceil(dkLen / 32);
    var out = new Uint8Array(blocks * 32);
    var sel = saltBytes.length;
    if (sel > 51) throw new Error('sel trop long');
    for (var b = 1; b <= blocks; b++) {
      var msg = new Uint8Array(sel + 4);
      msg.set(saltBytes, 0);
      msg[sel] = (b >>> 24) & 255; msg[sel + 1] = (b >>> 16) & 255;
      msg[sel + 2] = (b >>> 8) & 255; msg[sel + 3] = b & 255;
      var u = hmacTail(innerBase, outerBase, msg);
      var t = new Uint8Array(u);
      for (var j = 1; j < iterations; j++) {
        u = hmacTail(innerBase, outerBase, u);
        for (var k = 0; k < 32; k++) t[k] ^= u[k];
      }
      out.set(t, (b - 1) * 32);
    }
    return out.subarray(0, dkLen);
  }

  // --- AES-256 (JavaScript pur) --------------------------------------------

  var SBOX = new Uint8Array(256);
  var INV_SBOX = new Uint8Array(256);

  (function initSbox() {
    var p = 1, q = 1;
    do {
      p = p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0);
      q ^= q << 1;
      q ^= q << 2;
      q ^= q << 4;
      q &= 0xff;
      if (q & 0x80) q ^= 0x09;
      var x = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^
              ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4));
      var s = (x ^ 0x63) & 0xff;
      SBOX[p] = s;
      INV_SBOX[s] = p;
    } while (p !== 1);
    SBOX[0] = 0x63;
    INV_SBOX[0x63] = 0;
  })();

  function xtime(a) { return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff; }

  function mul(a, b) {
    var r = 0;
    for (var i = 0; i < 8; i++) {
      if (b & 1) r ^= a;
      a = xtime(a);
      b >>= 1;
    }
    return r;
  }

  function expandKey256(key) {
    var rk = new Uint8Array(240);
    rk.set(key, 0);
    var bytes = 32;
    var rcon = 1;
    var tmp = new Uint8Array(4);
    while (bytes < 240) {
      for (var i = 0; i < 4; i++) tmp[i] = rk[bytes - 4 + i];
      if (bytes % 32 === 0) {
        var t = tmp[0];
        tmp[0] = SBOX[tmp[1]] ^ rcon;
        tmp[1] = SBOX[tmp[2]];
        tmp[2] = SBOX[tmp[3]];
        tmp[3] = SBOX[t];
        rcon = xtime(rcon);
      } else if (bytes % 32 === 16) {
        for (var j = 0; j < 4; j++) tmp[j] = SBOX[tmp[j]];
      }
      for (var k = 0; k < 4; k++) rk[bytes + k] = rk[bytes - 32 + k] ^ tmp[k];
      bytes += 4;
    }
    return rk;
  }

  function addRoundKey(s, rk, round) {
    var off = round * 16;
    for (var i = 0; i < 16; i++) s[i] ^= rk[off + i];
  }

  function aesEncryptBlock(inp, rk, out) {
    var s = new Uint8Array(16);
    s.set(inp, 0);
    addRoundKey(s, rk, 0);
    var t = new Uint8Array(16);
    for (var round = 1; round <= 14; round++) {
      var i;
      for (i = 0; i < 16; i++) t[i] = SBOX[s[i]];
      // ShiftRows (état colonne par colonne : s[col*4 + ligne])
      for (i = 0; i < 4; i++) {
        s[i * 4 + 0] = t[i * 4 + 0];
        s[i * 4 + 1] = t[((i + 1) % 4) * 4 + 1];
        s[i * 4 + 2] = t[((i + 2) % 4) * 4 + 2];
        s[i * 4 + 3] = t[((i + 3) % 4) * 4 + 3];
      }
      if (round !== 14) {
        for (i = 0; i < 4; i++) {
          var a0 = s[i * 4], a1 = s[i * 4 + 1], a2 = s[i * 4 + 2], a3 = s[i * 4 + 3];
          var x = a0 ^ a1 ^ a2 ^ a3;
          t[i * 4] = a0 ^ x ^ xtime(a0 ^ a1);
          t[i * 4 + 1] = a1 ^ x ^ xtime(a1 ^ a2);
          t[i * 4 + 2] = a2 ^ x ^ xtime(a2 ^ a3);
          t[i * 4 + 3] = a3 ^ x ^ xtime(a3 ^ a0);
        }
        s.set(t, 0);
      }
      addRoundKey(s, rk, round);
    }
    out.set(s, 0);
  }

  function aesDecryptBlock(inp, rk, out) {
    var s = new Uint8Array(16);
    s.set(inp, 0);
    addRoundKey(s, rk, 14);
    var t = new Uint8Array(16);
    for (var round = 13; round >= 0; round--) {
      var i;
      // InvShiftRows
      for (i = 0; i < 4; i++) {
        t[i * 4 + 0] = s[i * 4 + 0];
        t[i * 4 + 1] = s[((i + 3) % 4) * 4 + 1];
        t[i * 4 + 2] = s[((i + 2) % 4) * 4 + 2];
        t[i * 4 + 3] = s[((i + 1) % 4) * 4 + 3];
      }
      for (i = 0; i < 16; i++) s[i] = INV_SBOX[t[i]];
      addRoundKey(s, rk, round);
      if (round !== 0) {
        for (i = 0; i < 4; i++) {
          var a0 = s[i * 4], a1 = s[i * 4 + 1], a2 = s[i * 4 + 2], a3 = s[i * 4 + 3];
          t[i * 4] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9);
          t[i * 4 + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13);
          t[i * 4 + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11);
          t[i * 4 + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14);
        }
        s.set(t, 0);
      }
    }
    out.set(s, 0);
  }

  // --- GCM -----------------------------------------------------------------

  function inc32(ctr) {
    for (var i = 15; i >= 12; i--) {
      ctr[i] = (ctr[i] + 1) & 255;
      if (ctr[i] !== 0) break;
    }
  }

  function gfMul(x, y) {
    var z = new Uint8Array(16);
    var v = new Uint8Array(y);
    for (var i = 0; i < 16; i++) {
      var xi = x[i];
      for (var bit = 7; bit >= 0; bit--) {
        if ((xi >> bit) & 1) {
          for (var j = 0; j < 16; j++) z[j] ^= v[j];
        }
        var lsb = v[15] & 1;
        for (j = 15; j > 0; j--) v[j] = ((v[j] >>> 1) | ((v[j - 1] & 1) << 7)) & 255;
        v[0] = (v[0] >>> 1) & 127;
        if (lsb) v[0] ^= 0xe1;
      }
    }
    return z;
  }

  function ghash(h, data) {
    var x = new Uint8Array(16);
    var len = data.length;
    var i, j;
    for (i = 0; i < len; i += 16) {
      var blk = new Uint8Array(16);
      blk.set(data.subarray(i, Math.min(len, i + 16)));
      for (j = 0; j < 16; j++) x[j] ^= blk[j];
      x = gfMul(x, h);
    }
    var lb = new Uint8Array(16);
    var bits = len * 8;
    var hi = Math.floor(bits / 0x100000000);
    var lo = bits >>> 0;
    lb[8] = (hi >>> 24) & 255; lb[9] = (hi >>> 16) & 255;
    lb[10] = (hi >>> 8) & 255; lb[11] = hi & 255;
    lb[12] = (lo >>> 24) & 255; lb[13] = (lo >>> 16) & 255;
    lb[14] = (lo >>> 8) & 255; lb[15] = lo & 255;
    for (j = 0; j < 16; j++) x[j] ^= lb[j];
    return gfMul(x, h);
  }

  function gcmDecryptJs(key, iv, ct, tag) {
    var rk = expandKey256(key);
    var zero = new Uint8Array(16);
    var h = new Uint8Array(16);
    aesEncryptBlock(zero, rk, h);
    var j0 = new Uint8Array(16);
    j0.set(iv, 0);
    j0[15] = 1;
    var s = ghash(h, ct);
    var ej0 = new Uint8Array(16);
    aesEncryptBlock(j0, rk, ej0);
    var calc = new Uint8Array(16);
    for (var i = 0; i < 16; i++) calc[i] = s[i] ^ ej0[i];
    var diff = 0;
    for (i = 0; i < 16; i++) diff |= calc[i] ^ tag[i];
    if (diff !== 0) throw new Error('code incorrect');
    var out = new Uint8Array(ct.length);
    var ctr = new Uint8Array(j0);
    var ks = new Uint8Array(16);
    for (var off = 0; off < ct.length; off += 16) {
      inc32(ctr);
      aesEncryptBlock(ctr, rk, ks);
      var n = Math.min(16, ct.length - off);
      for (var k = 0; k < n; k++) out[off + k] = ct[off + k] ^ ks[k];
    }
    return out;
  }

  // --- enveloppe -----------------------------------------------------------

  function valider(env) {
    if (!env || typeof env !== 'object') throw new Error('enveloppe absente');
    if (env.v !== 2) throw new Error('version inconnue');
    if (env.chiffre !== 'AES-256-GCM') throw new Error('chiffrement inconnu');
    if (env.kdf !== 'PBKDF2-HMAC-SHA256') throw new Error('dérivation inconnue');
    var it = Number(env.iterations);
    if (!isFinite(it) || it < ITER_MIN || it > ITER_MAX) throw new Error('itérations invalides');
    var sel = b64Decode(env.sel), iv = b64Decode(env.iv);
    var ct = b64Decode(env.donnees), tag = b64Decode(env.tag);
    if (sel.length !== SEL_LEN) throw new Error('sel invalide');
    if (iv.length !== IV_LEN) throw new Error('iv invalide');
    if (tag.length !== TAG_LEN) throw new Error('tag invalide');
    return { iterations: it, sel: sel, iv: iv, ct: ct, tag: tag };
  }

  function aWebCrypto() {
    if (R1Chiffrement.repliSeulement) return false;
    if (typeof global !== 'undefined' && global.__R1_FORCER_REPLI__) return false;
    return typeof crypto !== 'undefined' && crypto && crypto.subtle &&
      typeof crypto.subtle.importKey === 'function' &&
      typeof crypto.subtle.deriveBits === 'function';
  }

  function deriverJs(env, code) {
    var p = valider(env);
    return pbkdf2Sha256Js(utf8Encode(String(code)), p.sel, p.iterations, 32);
  }

  function deriverWeb(env, code) {
    var p = valider(env);
    var base = crypto.subtle.importKey('raw', utf8Encode(String(code)), 'PBKDF2', false, ['deriveBits']);
    return base.then(function (k) {
      return crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: p.sel, iterations: p.iterations, hash: 'SHA-256' }, k, 256);
    }).then(function (bits) { return new Uint8Array(bits); });
  }

  function deriverOctets(env, code) {
    return aWebCrypto() ? deriverWeb(env, code) : Promise.resolve(deriverJs(env, code));
  }

  function dechiffrerOctetsAvecCle(env, cle) {
    var p = valider(env);
    if (!cle || cle.length !== 32) return Promise.reject(new Error('clé invalide'));
    if (aWebCrypto()) {
      var data = new Uint8Array(p.ct.length + p.tag.length);
      data.set(p.ct, 0);
      data.set(p.tag, p.ct.length);
      return crypto.subtle.importKey('raw', cle, { name: 'AES-GCM' }, false, ['decrypt'])
        .then(function (k) {
          return crypto.subtle.decrypt({ name: 'AES-GCM', iv: p.iv, tagLength: 128 }, k, data);
        })
        .then(function (buf) { return new Uint8Array(buf); });
    }
    return new Promise(function (resolve, reject) {
      try { resolve(gcmDecryptJs(cle, p.iv, p.ct, p.tag)); }
      catch (e) { reject(e); }
    });
  }

  function dechiffrerOctets(env, code) {
    return deriverOctets(env, code).then(function (cle) {
      return dechiffrerOctetsAvecCle(env, cle);
    });
  }

  function dechiffrer(env, code) {
    return dechiffrerOctets(env, code).then(function (octets) {
      return JSON.parse(utf8Decode(octets));
    });
  }

  // HMAC-SHA256 en JavaScript pur (repli quand WebCrypto manque), message de longueur
  // quelconque. `cle` et `message` : Uint8Array (ou chaîne pour le message).
  function hmacSha256(cle, message) {
    var bloc = 64;
    var k = new Uint8Array(bloc);
    var brut = (cle instanceof Uint8Array) ? cle : new Uint8Array(cle || []);
    if (brut.length > bloc) k.set(sha256(brut));
    else k.set(brut);
    var msg = (message instanceof Uint8Array) ? message : utf8Encode(String(message));
    var interne = new Uint8Array(bloc + msg.length);
    var externe = new Uint8Array(bloc + 32);
    var i;
    for (i = 0; i < bloc; i++) {
      interne[i] = k[i] ^ 0x36;
      externe[i] = k[i] ^ 0x5c;
    }
    interne.set(msg, bloc);
    externe.set(sha256(interne), bloc);
    return sha256(externe);
  }

  R1Chiffrement.b64Encode = b64Encode;
  R1Chiffrement.b64Decode = b64Decode;
  R1Chiffrement.utf8Encode = utf8Encode;
  R1Chiffrement.utf8Decode = utf8Decode;
  R1Chiffrement.deriverOctets = deriverOctets;
  R1Chiffrement.dechiffrerOctetsAvecCle = dechiffrerOctetsAvecCle;
  R1Chiffrement.dechiffrerOctets = dechiffrerOctets;
  R1Chiffrement.dechiffrer = dechiffrer;
  R1Chiffrement.hmacSha256 = hmacSha256;
  R1Chiffrement._sha256 = sha256;
  R1Chiffrement._pbkdf2 = pbkdf2Sha256Js;

  global.R1Chiffrement = R1Chiffrement;
})(typeof window !== 'undefined' ? window : globalThis);
