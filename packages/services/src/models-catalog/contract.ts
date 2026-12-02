import { ServiceChannels } from "@vela/shared";
import type { ModelsCatalogState } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 模型能力目录服务契约（Vela 特有：对应 ZCode 的 Registry 模型能力视图）。
 * 数据源 models.dev 的 api.json；网络失败/缺缓存时降级为 unavailable+空表。
 */
export interface IModelsCatalogService {
  /** 返回目录（内存/磁盘缓存优先，陈旧时后台刷新）。 */
  list(): Promise<ModelsCatalogState>;
  /** 强制重新拉取。 */
  refresh(): Promise<ModelsCatalogState>;
}

export const IModelsCatalogService =
  createServiceDescriptor<IModelsCatalogService>(
    ServiceChannels.ModelsCatalog,
  );
