/**
 * Secrets in the phone's secure storage (Android Keystore / iOS Keychain), never in SQLite:
 *
 *   tl.refresh            the session's refresh token (rotated on every refresh)
 *   tl.device             this device's id (gate-<uuid>), made once
 *   tl.sign               the scan signing key (ECDSA P-256 private key, hex): signs every scan record
 *   tl.devtok.<company>   the device token per organization { deviceKey, token, keyRegistered }
 *
 * Readable only while the phone is unlocked, and only on this device (not restored from a backup to another phone).
 */
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

const OPTS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const safeKey = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');

export const getSecret = (k) => SecureStore.getItemAsync(safeKey(k), OPTS);
export const setSecret = (k, v) => SecureStore.setItemAsync(safeKey(k), v, OPTS);
export const deleteSecret = (k) => SecureStore.deleteItemAsync(safeKey(k), OPTS).catch(() => {});

let deviceIdPromise = null;
/** This phone's scanner id (the web scanner's deviceId()), made once and kept. */
export function deviceId() {
  if (!deviceIdPromise) {
    deviceIdPromise = (async () => {
      let id = await getSecret('tl.device');
      if (!id) {
        id = `gate-${Crypto.randomUUID()}`;
        await setSecret('tl.device', id);
      }
      return id;
    })().catch((err) => {
      deviceIdPromise = null;
      throw err;
    });
  }
  return deviceIdPromise;
}
