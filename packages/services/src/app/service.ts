import type { IAppService } from "#src/app/contract.js";

/** AppService 实现：返回构建期注入的版本、平台与 userData 数据目录。 */
export class AppServiceImpl implements IAppService {
  constructor(
    private readonly version: string,
    private readonly platform: string,
    private readonly dataDir: string | null,
  ) {}

  async info(): Promise<{ version: string; platform: string; dataDir: string | null }> {
    return {
      version: this.version,
      platform: this.platform,
      dataDir: this.dataDir,
    };
  }
}
