/**
 * Loaded first (index.js). @noble/curves makes signing keys with the global crypto.getRandomValues, which React
 * Native doesn't provide: expo-crypto's secure generator is installed there.
 */
import * as Crypto from 'expo-crypto';

if (!globalThis.crypto) globalThis.crypto = {};
if (!globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues = (arr) => Crypto.getRandomValues(arr);
