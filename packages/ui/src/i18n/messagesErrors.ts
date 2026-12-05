export const errorMessages = {
  "vela.error.sessionBusy": "当前任务正在执行，请等本轮结束后再发送。",
  "vela.error.sessionNotFound": "任务不存在或已被删除。",
  "vela.error.modelNotConfigured":
    "当前任务还没有配置模型，请先在设置中选择模型。",
  "vela.error.subscribeTimeout": "会话加载超时，请重试。",
  "vela.error.projectNotFound": "项目不存在或已被移除。",
  "vela.error.providerNotFound": "当前供应商已停用或移除。请在输入框的模型菜单中切换模型，或在设置中启用供应商。",
  "vela.error.modelUnavailable": "当前模型已停用或移除。请在输入框的模型菜单中选择可用模型，再发送消息。",
  "vela.error.providerPersistFailed": "供应商配置保存失败，请重试。",
  "vela.error.credentialUnavailable": "Vela 无法读取此供应商已保存的 API Key。你可以在模型设置中重新填写，或退出 Vela 后从备份恢复对应的本地密钥文件再启动。项目和会话历史仍可查看。",
  "vela.error.credentialStorageUnavailable": "Vela 无法保存凭据。请确认应用数据目录可写且有足够空间，再重新保存。",
  "vela.error.permissionNotFound": "这条授权请求已失效，请等待任务继续。",
} as const;
