export function postHeadmasterSsoToken(dashboardUrl: string, token: string): void {
  const callbackUrl = new URL(dashboardUrl, window.location.origin);
  callbackUrl.pathname = `${callbackUrl.pathname.replace(/\/+$/, "")}/auth/sso-callback`;
  callbackUrl.search = "";
  callbackUrl.hash = "";

  const form = document.createElement("form");
  form.method = "POST";
  form.action = callbackUrl.toString();
  form.hidden = true;

  const tokenInput = document.createElement("input");
  tokenInput.type = "hidden";
  tokenInput.name = "access_token";
  tokenInput.value = token;
  form.append(tokenInput);
  document.body.append(form);
  form.submit();
}
