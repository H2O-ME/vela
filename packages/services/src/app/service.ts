import type { IAppService } from "#src/app/contract.js";

/** AppService 实现：返回构建期注入的版本与平台信息。 */
export class AppServiceImpl implements IAppService {
  constructor(
    private readonly version: string,
    private readonly platform: string,
  ) {}

  async info(): Promise<{ version: string; platform: string; homeDir: string | null }> {
    return {
      version: this.version,
      platform: this.platform,
      homeDir: null,
    };
  }
}
