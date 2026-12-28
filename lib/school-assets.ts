/**
 * Per-school files (logo, login background, login panel) live in S3 under
 * `<tenantId>/...`, the same layout the tenant kit's `schoolLogo` uses:
 *
 *   <tenantId>/images/logo.jpeg       school logo (read by every dashboard)
 *   <tenantId>/images/login-bg.png    picture on the image-left login page
 *   <tenantId>/login/panel.html       welcome panel on the saffron login page
 *
 * With NEXT_PUBLIC_ASSETS_ORIGIN set (the bucket or CloudFront URL) the files
 * come from there, so a new school is an upload, not a commit. Unset, they come
 * from this app's own /assets folder, which is how it worked before.
 */
export function schoolAsset(tenantId: string, path: string): string {
  const key = `${tenantId}/${path.replace(/^\//, "")}`;
  const origin = process.env.NEXT_PUBLIC_ASSETS_ORIGIN?.replace(/\/$/, "");
  return origin ? `${origin}/${key}` : `/assets/${key}`;
}

/** Shown when a school has not uploaded its own login background. */
export const DEFAULT_LOGIN_BACKGROUND = "/assets/campus-hero.png";
