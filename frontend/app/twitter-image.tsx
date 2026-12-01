import { SITE_TITLE } from "@/lib/site";

// Same picture as the Open Graph image (route config is declared here, not re-exported).
export { default } from "./opengraph-image";
export const alt = SITE_TITLE;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
