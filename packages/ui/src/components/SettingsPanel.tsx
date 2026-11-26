import { useState } from "react";
import { Check, X } from "lucide-react";
import type { ProviderView } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";

/**
 * 设置面板。
 *
 * 只做当前真正需要的两件事：Provider 密钥配置与默认模型选择。
 * ZCode 的设置页有 20+ 分组，那是长期演化出来的；Vela 现阶段堆设置项
 * 只会让用户找不到唯一重要的那个——"填 API Key"。
 *
 * 注意：本组件不直接调用 RPC。所有写入经 store 的 `saveProvider`，
 * 这样"UI 只发意图"这条约束在代码里可验证（见 AGENTS.md 的分层约定）。
 */
export function SettingsPanel({ onClose }: { onClose(): void }) {
  const providers = useVelaStore((state) => state.providers);
  const loadProviders = useVelaStore((state) => state.loadProviders);
  const saveProvider = useVelaStore((state) => state.saveProvider);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] p-8">
      <div
        className={cn(
          "flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-[var(--radius-panel)]",
          "border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-menu)]",
        )}
      >
        <header className="flex flex-none items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
          <h2 className="text-ui-lg font-semibold text-[var(--color-foreground)]">
            {t("settings.title")}
          </h2>
          <Button variant="ghost" size="icon" onClick={onClose} title={t("common.close")}>
            <X className="size-4" strokeWidth={1.8} />
          </Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <p className="mb-3 text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
            {t("vela.settings.description")}
          </p>

          <div className="flex flex-col gap-2">
            {providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                editing={editing === provider.id}
                onEdit={() => setEditing(provider.id)}
                onCancel={() => setEditing(null)}
                onSaved={() => setEditing(null)}
                saveProvider={saveProvider}
              />
            ))}
          </div>
        </div>

        <footer className="flex flex-none items-center justify-between border-t border-[var(--color-border)] px-4 py-2.5">
          <span className="text-ui-xs text-[var(--color-foreground-subtlest)]">
            {t("vela.settings.configuredCount", {
              configured: providers.filter((entry) => entry.hasApiKey).length,
              total: providers.length,
            })}
          </span>
          <Button variant="secondary" size="sm" onClick={() => void loadProviders()}>
            {t("vela.settings.refresh")}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function ProviderRow({
  provider,
  editing,
  onEdit,
  onCancel,
  onSaved,
  saveProvider,
}: {
  provider: ProviderView;
  editing: boolean;
  onEdit(): void;
  onCancel(): void;
  onSaved(): void;
  saveProvider(input: {
    id: string;
    name: string;
    kind: string;
    baseUrl: string | null;
    apiKey?: string;
  }): Promise<void>;
}) {
  const [name, setName] = useState(provider.name);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setLocalError(null);
    try {
      await saveProvider({
        id: provider.id,
        name: name.trim() || provider.name,
        kind: provider.kind,
        baseUrl: baseUrl.trim() || null,
        // 空字符串表示"保持现有密钥"，因此只有用户实际输入内容时才传递该字段。
        ...(apiKey.trim().length > 0 ? { apiKey: apiKey.trim() } : {}),
      });
      setApiKey("");
      onSaved();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-lg border border-[var(--color-border)]">
      <div className="flex items-center gap-2 px-2.5 py-2">
        <span className="text-ui-base font-medium text-[var(--color-foreground)]">
          {provider.name}
        </span>
        <span className="font-mono text-ui-xs text-[var(--color-foreground-subtlest)]">
          {provider.kind}
        </span>
        {provider.hasApiKey ? (
          <span className="flex items-center gap-1 text-ui-xs text-[var(--color-success)]">
            <Check className="size-2.5" strokeWidth={3} />
            {t("vela.settings.configured")}
          </span>
        ) : (
          <span className="text-ui-xs text-[var(--color-warning)]">
            {t("vela.settings.needsKey")}
          </span>
        )}
        <div className="flex-1" />
        {!editing ? (
          <Button variant="ghost" size="xs" onClick={onEdit}>
            {provider.hasApiKey ? t("common.edit") : t("vela.settings.configure")}
          </Button>
        ) : null}
      </div>

      {editing ? (
        <div className="flex flex-col gap-2 border-t border-[var(--color-border)] px-2.5 py-2">
          <Field label={t("vela.settings.displayName")}>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label={t("vela.settings.baseUrl")}>
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={
                provider.kind === "anthropic"
                  ? "https://api.anthropic.com"
                  : "https://api.openai.com/v1"
              }
              className={inputClass}
            />
          </Field>
          <Field label={t("vela.settings.apiKey")}>
            <input
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              type="password"
              autoComplete="off"
              placeholder={
                provider.hasApiKey ? t("vela.settings.keepKeyHint") : "sk-..."
              }
              className={inputClass}
            />
          </Field>
          {localError ? (
            <p className="text-ui-xs text-[var(--color-danger)]">{localError}</p>
          ) : null}
          <div className="flex justify-end gap-1.5 pt-1">
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" size="sm" onClick={() => void save()} disabled={saving}>
              {saving ? t("vela.settings.saving") : t("common.save")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const inputClass = cn(
  "h-7 w-full rounded-md border border-[var(--color-input-border)] bg-[var(--color-input)] px-2",
  "text-ui-sm text-[var(--color-foreground)] placeholder:text-[var(--color-foreground-subtlest)]",
  "outline-none focus:border-[var(--color-input-border-focused)]",
);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-ui-xs font-medium text-[var(--color-foreground-subtle)]">{label}</span>
      {children}
    </label>
  );
}
