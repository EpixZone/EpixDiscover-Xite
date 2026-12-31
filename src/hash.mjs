import { sha256, sha512 as hash512 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export function digest(text) {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

export function sha512(bytes) {
  return bytesToHex(hash512(bytes).subarray(0, 32));
}
