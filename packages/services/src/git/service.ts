import type { IGitService } from "#src/git/contract.js";
import type { GitService } from "#src/git-service.js";

/** GitService 实现：薄封装，把契约参数转发给 Git 领域服务。 */
export class GitServiceImpl implements IGitService {
  constructor(private readonly git: GitService) {}

  status(input: { rootPath: string }) {
    return this.git.status(input.rootPath);
  }

  getChanges(input: { rootPath: string }) {
    return this.git.getChanges(input.rootPath);
  }

  diff(input: Parameters<IGitService["diff"]>[0]) {
    return this.git.diff(input.rootPath, input.path, input.sourceId);
  }
}
