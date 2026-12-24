// Prints a new RS256 key pair as env lines: node scripts/generate-keys.mjs
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const line = (pem) => `'${pem.trim().replaceAll("\n", "\\n")}'`;
console.log(`JWT_PRIVATE_KEY=${line(privateKey)}`);
console.log(`JWT_PUBLIC_KEY=${line(publicKey)}`);
