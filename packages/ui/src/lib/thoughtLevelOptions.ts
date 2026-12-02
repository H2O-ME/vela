import { t } from "../i18n/messages.js";

/**
 * 照 ZCode `chat-input-toolbar/thoughtLevelOptions.ts` + `thoughtLevelLabels.ts`：
 * 档位值的「关闭档」识别与展示词表。两处必须查同一张表，因此合并在一个纯函数文件里。
 */
const NO_THOUGHT_LEVEL_VALUES = new Set([
  "disabled",
  "false",
  "no",
  "none",
  "nothink",
  "no-think",
  "no_think",
  "off",
]);

export function isNoThoughtLevel(entry: { value: string }): boolean {
  return NO_THOUGHT_LEVEL_VALUES.has(entry.value.trim().toLowerCase());
}

const THOUGHT_LEVEL_LABEL_IDS: Record<string, Parameters<typeof t>[0]> = {
  disabled: "chat.toolbar.thoughtLevel.value.off",
  false: "chat.toolbar.thoughtLevel.value.off",
  no: "chat.toolbar.thoughtLevel.value.off",
  none: "chat.toolbar.thoughtLevel.value.off",
  nothink: "chat.toolbar.thoughtLevel.value.off",
  "no-think": "chat.toolbar.thoughtLevel.value.off",
  no_think: "chat.toolbar.thoughtLevel.value.off",
  off: "chat.toolbar.thoughtLevel.value.off",
  enable: "chat.toolbar.thoughtLevel.value.on",
  enabled: "chat.toolbar.thoughtLevel.value.on",
  on: "chat.toolbar.thoughtLevel.value.on",
  true: "chat.toolbar.thoughtLevel.value.on",
  low: "chat.toolbar.thoughtLevel.value.low",
  minimal: "chat.toolbar.thoughtLevel.value.minimal",
  medium: "chat.toolbar.thoughtLevel.value.medium",
  high: "chat.toolbar.thoughtLevel.value.high",
  "extra-high": "chat.toolbar.thoughtLevel.value.xhigh",
  extra_high: "chat.toolbar.thoughtLevel.value.xhigh",
  xhigh: "chat.toolbar.thoughtLevel.value.xhigh",
  max: "chat.toolbar.thoughtLevel.value.max",
  ultra: "chat.toolbar.thoughtLevel.value.ultra",
};

/** 表里没有的值返回 undefined，调用方原样显示 provider 自己的档位名。 */
export function thoughtLevelLabelId(value: string): Parameters<typeof t>[0] | undefined {
  const normalized = value.trim().toLowerCase();
  return Object.hasOwn(THOUGHT_LEVEL_LABEL_IDS, normalized)
    ? THOUGHT_LEVEL_LABEL_IDS[normalized]
    : undefined;
}

export function getThoughtLevelLabel(value: string): string {
  const id = thoughtLevelLabelId(value);
  return id ? t(id) : value;
}
