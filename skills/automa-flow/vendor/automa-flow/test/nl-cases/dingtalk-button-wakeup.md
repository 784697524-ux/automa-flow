---
name: dingtalk-button-wakeup
expect:
  labels:
    - trigger
    - tab-url
    - javascript-code
    - javascript-code
  edges: 3
  maxLintErrors: 0
  contains:
    - "visit-web"
    - "dingtalkEntryUrl"
    - "targetRecordId"
    - "targetBaseId"
    - "targetTableId"
    - "rowScopeValidated"
    - "dingtalkProofPassed"
---
让每条 AI 表格记录有一个浏览器入口按钮。先确认表、入口辅助列、已有按钮列、单个就绪字段、
用户选定的官方业务页和独立入口标记。离线生成新行补入口工作流、已有行仅辅助列补填和按钮
绑定提案。只读唤起工作流使用独立标记，取得触发标签页 URL 后严格核对页面和三个定位参数，
通过后仅输出日志和成功变量。主业务 guard 必须先核定位再读取认证，不猜用户表或页面选择器，
也不把唤起验证描述成上传、发布或表格回写的成功证明。
