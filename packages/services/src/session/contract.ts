import { ServiceChannels } from "@vela/shared";
import type { ConversationRow, Session } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 会话服务契约。
 *
 * 布局照 ZCode：interface 与同名 const 同文件。
 */
export interface ISessionService {
  list(input: { projectId?: string; includeArchived?: boolean }): Promise<Session[]>;
  create(input: {
    projectId: string;
    title?: string;
    model?: { providerId: string; modelId: string } | null;
  }): Promise<Session>;
  patch(input: {
    sessionId: string;
    title?: string;
    archived?: boolean;
    model?: { providerId: string; modelId: string } | null;
  }): Promise<Session>;
  remove(input: { sessionId: string }): Promise<{ ok: true }>;
  /** 全量行列表：首屏与 resync 都走这里。 */
  rows(input: { sessionId: string }): Promise<ConversationRow[]>;
}

export const ISessionService = createServiceDescriptor<ISessionService>(
  ServiceChannels.Session,
);
