# 由 quota-adapter-authoring 生成的 Host-only 适配器 bundle 配置。
# 不会自动安装，需由使用者显式添加这条插件行。
- insert:
    - id: {{PATCH_ID_JSON}}
      name: {{PACKAGE_JSON}}
      config: {}
