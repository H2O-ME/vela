import { memo } from "react";
import { t } from "../i18n/messages.js";
import { isRunningStatus, type ToolRow } from "./toolRowShared.js";

/** ZCode ToolCallBlocks/renderers/skill.tsx。消费 Skill 已有的结构化输入和文本输出。 */
export const SkillToolDetails = memo(function SkillToolDetails({ row }: { row: ToolRow }) {
  const input = row.input && typeof row.input === "object" ? row.input as Record<string, unknown> : {};
  const skill = typeof input.skill === "string" ? input.skill : input.name;
  const args = typeof input.args === "string" ? input.args : undefined;
  const output = row.error?.message || row.output?.text || row.error?.code;
  return (
    <div className="my-2 min-w-0 space-y-3 rounded-xl border border-border bg-panel px-4 py-3 text-ui-base [contain:layout_paint]">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2 text-foreground-subtle">
          <span>{t("chat.toolCall.skill.label")}</span>
          {typeof skill === "string" && (
            <code className="rounded-md bg-surface px-2 py-1 font-mono wrap-anywhere text-foreground">{skill}</code>
          )}
        </div>
        {args && (
          <div className="flex items-start gap-2 text-foreground-subtle">
            <span className="shrink-0">{t("chat.toolCall.skill.args")}</span>
            <pre className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{args}</pre>
          </div>
        )}
      </div>
      {output ? (
        <pre className="max-h-25 overflow-auto overscroll-contain font-mono whitespace-pre-wrap wrap-anywhere text-foreground-subtle select-text">{output}</pre>
      ) : !isRunningStatus(row.status) ? (
        <p className="text-foreground-subtle">{t("chat.toolCall.skill.noOutput")}</p>
      ) : null}
    </div>
  );
});
