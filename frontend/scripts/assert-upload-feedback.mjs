import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSource = readFileSync(path.join(root, "src", "App.tsx"), "utf8");
const cssSource = readFileSync(path.join(root, "src", "styles.css"), "utf8");

const requiredAppSnippets = [
  "const SUCCESS_FEEDBACK_DURATION_MS = 3000",
  "const [isUploading, setIsUploading] = useState(false)",
  "const [uploadFeedback, setUploadFeedback]",
  "notice?.type !== \"success\"",
  "uploadFeedback?.type !== \"success\"",
  "window.setTimeout",
  "onNotice(\"城市已创建\", \"success\")",
  "onNotice(\"地点已创建\", \"success\")",
  "onNotice(`上传成功：${uploaded.length} 张照片`, \"success\")",
  "aria-busy={isUploading}",
  "role={uploadFeedback.type === \"error\" ? \"alert\" : \"status\"}",
  "上传中...",
  "上传成功",
  "disabled={isUploading}"
];

for (const snippet of requiredAppSnippets) {
  if (!appSource.includes(snippet)) {
    throw new Error(`Upload feedback is missing app snippet: ${snippet}`);
  }
}

const requiredCssSnippets = [
  ".upload-feedback",
  ".upload-feedback.success",
  ".upload-feedback.error",
  ".upload-feedback.working"
];

for (const snippet of requiredCssSnippets) {
  if (!cssSource.includes(snippet)) {
    throw new Error(`Upload feedback is missing CSS snippet: ${snippet}`);
  }
}
