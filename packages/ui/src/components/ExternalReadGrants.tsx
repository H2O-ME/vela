import { useEffect, useState } from "react";
import type { ExternalReadScope } from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";
import { describeError } from "../lib/errors.js";

/** The Host owns these grants. Reopening the permission menu refreshes the list. */
export function ExternalReadGrants({ sessionId }: { sessionId: string }) {
  const { agentService } = useVelaServices();
  const [grants, setGrants] = useState<ExternalReadScope[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void agentService.listExternalReadGrants({ sessionId }).then(
      (scopes) => { if (active) setGrants(scopes); },
      (cause: unknown) => { if (active) setError(describeError(cause)); },
    );
    return () => { active = false; };
  }, [sessionId, agentService]);

  async function revoke(scope: ExternalReadScope): Promise<void> {
    try {
      await agentService.revokeExternalReadGrant({ sessionId, scope });
      setGrants((current) => current.filter((entry) => entry !== scope));
      setError("");
    } catch (cause) {
      setError(describeError(cause));
    }
  }

  if (!grants.length && !error) return null;
  return (
    <section className="border-t border-[var(--color-border)] p-2">
      <h3 className="text-ui-sm font-medium">本会话的项目外只读权限</h3>
      <ul className="max-h-48 overflow-y-auto">
        {grants.map((scope) => (
          <li key={scope.kind + scope.path} className="flex items-center gap-2 py-1">
            <span className="min-w-0 flex-1 break-all text-ui-sm">
              {scope.kind === "file" ? "文件" : "目录"} · {scope.path}
            </span>
            <button type="button" className="shrink-0 underline" onClick={() => void revoke(scope)}>撤销</button>
          </li>
        ))}
      </ul>
      {error ? <p role="alert" className="text-ui-sm">{error}</p> : null}
    </section>
  );
}
