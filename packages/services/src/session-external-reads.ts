import { isInsideCanonicalRoot } from "@vela/agent-core";
import type { ExternalReadScope } from "@vela/shared";

/** Grants apply to one visible conversation and its delegated tool requests until revoked. */
export class SessionExternalReads {
  private readonly grants = new Map<string, ExternalReadScope[]>();

  list(sessionId: string): ExternalReadScope[] {
    return [...(this.grants.get(sessionId) ?? [])];
  }

  allows(sessionId: string, target: ExternalReadScope): boolean {
    return this.list(sessionId).some((grant) => grant.kind === "directory"
      ? isInsideCanonicalRoot(grant.path, target.path)
      : target.kind === "file" && grant.path === target.path);
  }

  grant(sessionId: string, target: ExternalReadScope): void {
    if (!this.allows(sessionId, target)) this.grants.set(sessionId, [...this.list(sessionId), target]);
  }

  revoke(sessionId: string, target: ExternalReadScope): void {
    const remaining = this.list(sessionId).filter((entry) =>
      entry.kind !== target.kind || entry.path !== target.path);
    if (remaining.length) this.grants.set(sessionId, remaining);
    else this.forget(sessionId);
  }

  forget(sessionId: string): void {
    this.grants.delete(sessionId);
  }

  clear(): void {
    this.grants.clear();
  }
}
