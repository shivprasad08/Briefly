import { normalizeAssistantMarkdown } from "./markdown";

const jammed =
  "| Section | Content described in the document | |---------|-----------------------------------| | Title | Automated detection of ROP. | | Authors & Affiliations | Raja Sankari VM. | | Abstract | • Introduces QMViT. <br>• Aims to predict ROP. |";

const out = normalizeAssistantMarkdown(jammed);
console.log(out);
if (!out.includes("### Title") || !out.includes("- Introduces QMViT.")) {
  process.exit(1);
}
console.log("OK");
