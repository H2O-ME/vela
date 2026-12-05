import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  scryptSync,
} from "node:crypto";
import { createSecretFile, loadOrCreateSecret, readSecretFile, type AppPaths } from "./app-paths.js";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export class SecretBox {
  private readonly key: Buffer;

  constructor(secret: Buffer) {
    if (secret.length < 16) throw new Error("Secret material too short");
    this.key = scryptSync(secret, "vela-provider-secret", KEY_BYTES);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    // 存储格式：iv.tag.ciphertext（base64），避免把三段拼进同一段二进制导致解析歧义。
    return [
      iv.toString("base64"),
      tag.toString("base64"),
      encrypted.toString("base64"),
    ].join(".");
  }

  decrypt(payload: string): string {
    const [ivPart, tagPart, dataPart, extra] = payload.split(".");
    if (!ivPart || !tagPart || !dataPart || extra !== undefined)
      throw new Error("Malformed ciphertext");
    const iv = Buffer.from(ivPart, "base64");
    if (iv.length !== IV_BYTES) throw new Error("Malformed ciphertext");
    const decipher = createDecipheriv(ALGORITHM, this.key, iv, { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(tagPart, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataPart, "base64")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  }
}

export interface ProviderSecrets {
  encrypt(plaintext: string): string;
  decrypt(payload: string): string;
}

const RECOVERY_KEY = /^recovery:([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}):(.+)$/;

/** 用户重新输入密钥时保留旧密文，之后找回原密钥文件仍能恢复旧凭据。 */
export class FileProviderSecrets implements ProviderSecrets {
  private legacy: SecretBox | undefined;
  private readonly canCreateLegacy: boolean;
  private writableLegacy: boolean;
  private readonly recoveryBoxes = new Map<string, SecretBox>();
  private recoveryId: string | undefined;

  constructor(private readonly paths: AppPaths, legacyCiphers: readonly string[]) {
    this.canCreateLegacy = legacyCiphers.length === 0;
    try {
      this.legacy = new SecretBox(readSecretFile(paths.secretFile));
    } catch {
      // 密钥文件缺失或损坏时，用户仍可打开历史并重新配置模型。
    }
    // 来自其他安装的密钥文件长度也可能正确，须用现有密文确认它属于本机。
    const legacy = this.legacy;
    this.writableLegacy = !!legacy && (this.canCreateLegacy || legacyCiphers.some(payload => {
      try {
        legacy.decrypt(payload);
        return true;
      } catch {
        return false;
      }
    }));
  }

  decrypt(payload: string): string {
    const match = RECOVERY_KEY.exec(payload);
    try {
      const id = match?.[1];
      const cipher = match?.[2];
      if (id && cipher) {
        let box = this.recoveryBoxes.get(id);
        if (!box) {
          box = new SecretBox(readSecretFile(this.paths.secretFile + "." + id));
        }
        const plaintext = box.decrypt(cipher);
        this.recoveryBoxes.set(id, box);
        this.recoveryId ??= id;
        return plaintext;
      }
      if (this.legacy) return this.legacy.decrypt(payload);
    } catch {
      // RPC 只返回可用于指导恢复的错误码，避免暴露密钥、密文或文件路径。
    }
    throw new Error("provider.credential-unavailable");
  }

  encrypt(plaintext: string): string {
    if (!this.legacy && this.canCreateLegacy) {
      try {
        this.legacy = new SecretBox(loadOrCreateSecret(this.paths));
        this.writableLegacy = true;
      } catch {
        // 原文件有可能通过备份恢复，给新凭据另建密钥。
      }
    }
    if (this.legacy && this.writableLegacy) return this.legacy.encrypt(plaintext);
    if (!this.recoveryId) {
      const id = randomUUID();
      try {
        const box = new SecretBox(createSecretFile(this.paths.secretFile + "." + id));
        this.recoveryBoxes.set(id, box);
        this.recoveryId = id;
      } catch {
        throw new Error("provider.credential-storage-unavailable");
      }
    }
    const box = this.recoveryBoxes.get(this.recoveryId)!;
    return `recovery:${this.recoveryId}:${box.encrypt(plaintext)}`;
  }
}
