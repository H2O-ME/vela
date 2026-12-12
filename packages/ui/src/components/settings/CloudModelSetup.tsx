import { useState } from "react";
import type {
  CloudModelSetupResult,
  ProviderKind,
  ProviderView,
} from "@vela/shared";
import { pickDefaultModel } from "../../lib/providerSelection.js";
import { t } from "../../i18n/messages.js";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { Button } from "../ui/button.js";
import { DialogShell } from "../ui/prompt-dialog.js";
import {
  Field,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsControls.js";

const failureText: Record<
  Extract<CloudModelSetupResult, { ok: false }>["reason"],
  string
> = {
  address: "请填写完整的 HTTPS 接口地址，并移除地址中的账号、查询参数和片段。",
  "missing-key": "请填写供应商控制台签发的 API Key。",
  "unreadable-key": t("vela.error.credentialUnavailable"),
  "key-storage": t("vela.error.credentialStorageUnavailable"),
  "endpoint-changed":
    "接口地址或协议已改变。请重新输入准备在此地址使用的 API Key。",
  authentication:
    "供应商拒绝了密钥。请检查是否复制完整，或在供应商控制台重新签发。",
  permission: "供应商拒绝访问。请检查密钥权限、账户状态和模型开通情况。",
  model: "请核对供应商提供的模型 ID、接口地址及 API 格式，然后重试。",
  "rate-limit": "供应商限制了请求。请检查账户额度，或稍后重试。",
  timeout: "20 秒内没有收到模型回复。请检查网络和接口地址后重试。",
  network: "连接失败。请检查网络、代理、证书和接口地址。",
  service: "供应商暂时无法处理请求，请稍后重试。",
  response: "接口没有返回可识别的文本。请检查 API 格式和模型 ID。",
  changed: "配置在验证期间发生了变化。请关闭向导，重新选择供应商。",
};

type Choice = {
  value: string;
  name: string;
  kind: ProviderKind;
  provider?: ProviderView;
};

function providerChoices(providers: ProviderView[]): Choice[] {
  const existing = providers.map((p) => ({
    value: "saved/" + p.id,
    name: p.name,
    kind: p.kind,
    provider: p,
  }));
  const choices: Choice[] = [...existing];
  if (!providers.some((p) => p.id === "openai" && p.isBuiltin)) {
    choices.push({
      value: "openai",
      name: "OpenAI",
      kind: "openai-compatible",
    });
  }
  if (!providers.some((p) => p.id === "anthropic" && p.isBuiltin)) {
    choices.push({ value: "anthropic", name: "Anthropic", kind: "anthropic" });
  }
  choices.push({
    value: "custom",
    name: "自定义云端服务",
    kind: "openai-compatible",
  });
  return choices;
}

export function CloudModelSetupEntry({
  firstRun = false,
}: {
  firstRun?: boolean;
}) {
  const providers = useVelaStore((s) => s.providers);
  const loaded = useVelaStore((s) => s.providersLoaded);
  const preferredModel = useVelaStore((s) => s.preferredModel);
  const [open, setOpen] = useState(false);
  const showButton = !firstRun || (loaded && !pickDefaultModel(providers, null, null, preferredModel));
  return (
    <>
      {showButton &&
        (firstRun ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-4 py-2 text-ui-base">
            <span>{providers.some(provider => provider.apiKeyUnavailable)
              ? "Vela 无法读取已保存的 API Key。仍可查看历史，重新配置模型即可继续对话。"
              : "连接云端模型后即可开始对话"}</span>
            <Button variant="primary" onClick={() => setOpen(true)}>
              配置模型
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            连接云端模型
          </Button>
        ))}
      {open && (
        <CloudModelWizard
          providers={providers}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function CloudModelWizard({
  providers,
  onClose,
}: {
  providers: ProviderView[];
  onClose(): void;
}) {
  const choices = providerChoices(providers);
  const [selected, setSelected] = useState(
    choices.find(entry => entry.provider?.apiKeyUnavailable)?.value ?? choices[0]!.value,
  );
  const choice =
    choices.find((entry) => entry.value === selected) ?? choices[0]!;
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState("");
  return (
    <DialogShell
      open
      onCancel={() => {
        if (!busy) onClose();
      }}
      labelledBy="cloud-setup-title"
      className="max-h-[90vh] max-w-md overflow-y-auto p-5"
    >
      <h2 id="cloud-setup-title" className="text-ui-lg font-semibold">
        {success ? "云端模型已连接" : "连接云端模型"}
      </h2>
      {success ? (
        <div className="mt-3 space-y-4">
          <p role="status" className="text-ui-base">
            {success}
          </p>
          <Button variant="primary" autoFocus onClick={onClose}>
            完成
          </Button>
        </div>
      ) : (
        <>
          <p className="mb-4 mt-1 text-ui-sm text-[var(--color-foreground-subtle)]">
            使用供应商控制台提供的 API Key 和模型
            ID。点击验证时会发送一条简短请求，供应商可能计费。
          </p>
          <Field label="供应商" htmlFor="cloud-provider">
            <select
              id="cloud-provider"
              autoFocus
              disabled={busy}
              value={choice.value}
              className={settingsSelectClass}
              onChange={(event) => setSelected(event.target.value)}
            >
              {choices.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.name}
                </option>
              ))}
            </select>
          </Field>
          <CloudModelFields
            key={choice.value}
            choice={choice}
            busy={busy}
            setBusy={setBusy}
            onClose={onClose}
            onSuccess={setSuccess}
          />
        </>
      )}
    </DialogShell>
  );
}

function CloudModelFields({
  choice,
  busy,
  setBusy,
  onClose,
  onSuccess,
}: {
  choice: Choice;
  busy: boolean;
  setBusy(value: boolean): void;
  onClose(): void;
  onSuccess(message: string): void;
}) {
  const services = useVelaServices();
  const applyProvider = useVelaStore((s) => s.applyProviderChange);
  const applySession = useVelaStore((s) => s.applySessionChange);
  const setDraftModel = useVelaStore((s) => s.setDraftModel);
  const rememberPreferred = useVelaStore((s) => s.rememberPreferredModel);
  const sessionId = useVelaStore((s) => s.activeSessionId);
  const projectId = useVelaStore((s) => s.activeProjectId);
  const existing = choice.provider;
  const custom = choice.value === "custom";
  const [kind, setKind] = useState(choice.kind);
  const [name, setName] = useState(custom ? "" : choice.name);
  const [url, setUrl] = useState(existing?.baseUrl ?? "");
  const [key, setKey] = useState("");
  const [modelId, setModelId] = useState(
    existing?.models.find((m) => m.enabled)?.id ??
      existing?.models[0]?.id ??
      "",
  );
  const [error, setError] = useState("");

  async function connect() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await services.providerService.connectCloudModel({
        ...(existing ? { providerId: existing.id } : {}),
        kind,
        name: name.trim(),
        baseUrl: url.trim() || null,
        modelId: modelId.trim(),
        ...(key.trim() ? { apiKey: key.trim() } : {}),
      });
      if (!result.ok) {
        setError(failureText[result.reason]);
        return;
      }
      setKey("");
      applyProvider({ kind: "upserted", provider: result.provider });
      const model = { providerId: result.provider.id, modelId: modelId.trim() };
      void rememberPreferred(model);
      setDraftModel(model);
      if (sessionId) {
        try {
          const session = await services.sessionService.patch({
            sessionId,
            model,
          });
          applySession({ kind: "upserted", session });
        } catch {
          onSuccess(
            "模型配置已保存。当前会话未能切换，请在输入框的模型菜单中选择 " +
              model.modelId +
              "。",
          );
          return;
        }
      }
      onSuccess(
        model.modelId +
          " 已验证并选用。" +
          (projectId
            ? "可以发送第一条消息。"
            : "打开一个项目文件夹即可开始对话。"),
      );
    } catch {
      setError("未能完成配置。请检查 Vela 后台连接，重新打开向导后再试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mt-3 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <fieldset disabled={busy} className="space-y-3">
        {custom && (
          <>
            <Field label="显示名称" htmlFor="cloud-name">
              <input
                id="cloud-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={settingsInputClass}
              />
            </Field>
            <Field label="API 格式" htmlFor="cloud-kind">
              <select
                id="cloud-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as ProviderKind)}
                className={settingsSelectClass}
              >
                <option value="openai-compatible">
                  OpenAI Chat Completions
                </option>
                <option value="anthropic">Anthropic Messages</option>
              </select>
            </Field>
          </>
        )}
        <Field label="接口地址" htmlFor="cloud-url">
          <input
            id="cloud-url"
            type="url"
            required={custom}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={
              custom
                ? "供应商提供的 HTTPS Base URL"
                : kind === "anthropic"
                  ? "https://api.anthropic.com/v1"
                  : "https://api.openai.com/v1"
            }
            className={settingsInputClass}
          />
        </Field>
        <Field label="API Key" htmlFor="cloud-key">
          {existing?.apiKeyUnavailable && (
            <p className="mb-2 text-ui-sm text-[var(--color-warning)]" role="status">
              {failureText["unreadable-key"]} 验证通过后将替换此供应商的旧凭据。
            </p>
          )}
          <input
            id="cloud-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required={!existing?.hasApiKey}
            placeholder={
              existing?.hasApiKey
                ? "留空使用此供应商已保存的密钥"
                : "粘贴 API Key"
            }
            value={key}
            onChange={(e) => setKey(e.target.value)}
            className={settingsInputClass}
          />
        </Field>
        <Field label="模型 ID" htmlFor="cloud-model">
          <input
            id="cloud-model"
            list="cloud-known-models"
            required
            spellCheck={false}
            placeholder="填写供应商控制台显示的模型 ID"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            className={settingsInputClass}
          />
          <datalist id="cloud-known-models">
            {existing?.models.map((model) => (
              <option value={model.id} key={model.id} />
            ))}
          </datalist>
        </Field>
      </fieldset>
      {error && (
        <p role="alert" className="text-ui-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={
            busy ||
            !name.trim() ||
            !modelId.trim() ||
            (!key.trim() && !existing?.hasApiKey)
          }
        >
          {busy ? "正在验证…" : "验证并使用"}
        </Button>
      </div>
    </form>
  );
}
