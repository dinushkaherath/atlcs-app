export function emailConfigured(env) {
  return Boolean(env.ACS_FEEDBACK_EMAIL_ACCOUNT_ID&&env.ACS_FEEDBACK_EMAIL_TOKEN&&env.ACS_FEEDBACK_FROM);
}

export async function sendEmail(env,to,subject,text,html) {
  const {ACS_FEEDBACK_EMAIL_ACCOUNT_ID:account,ACS_FEEDBACK_EMAIL_TOKEN:token,ACS_FEEDBACK_FROM:from}=env;
  const endpoint='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+'/email/sending/send';
  const response=await fetch(endpoint,{
    method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({from,to,subject,text,...(html?{html}:{})}),
    signal:AbortSignal.timeout(10000),
    redirect:'error'
  });
  const {success,result}=await response.json();
  if (!response.ok||!success||!(result?.delivered?.includes(to)||result?.queued?.includes(to))) {
    throw new Error('Email provider did not accept the message.');
  }
}

export function resetEmailConfigured(env) {
  return Boolean(env.RESET_EMAIL)||emailConfigured(env);
}

export async function sendResetEmail(env,to,text,subject='Reset your ACS password',html) {
  if (env.RESET_EMAIL) {
    await env.RESET_EMAIL.send({from:'noreply@atlcs.app',to,subject,text,...(html?{html}:{})});
  } else {
    await sendEmail(env,to,subject,text,html);
  }
}

// Email clients need table layout and inline styles. The code stays one unbroken run of digits so it copies cleanly.
export function signupCodeHtml(code) {
  const font="font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Your ACS sign-up code</title>
<style>
@media (prefers-color-scheme:dark){
.page{background:#171717!important}
.card{background:#222222!important;border-color:#3a3a38!important}
.code{background:#30302e!important}
.ink{color:#f5f5f3!important}
.muted{color:#b5b5b0!important}
}
</style>
</head>
<body class="page" style="margin:0;padding:0;background:#f5f5f3">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${code} is your code. It works for 15 minutes.</div>
<table role="presentation" class="page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f5f3">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" class="card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background:#ffffff;border:1px solid #deded9;border-radius:20px;border-collapse:separate;overflow:hidden">
<tr><td align="center" bgcolor="#222222" style="background:#222222;padding:24px;border-radius:19px 19px 0 0">
<img src="https://atlcs.app/assets/acs-icon.png" width="72" height="72" alt="ACS" style="display:block;border:0;color:#ffffff;${font}font-size:24px;font-weight:700">
<div style="${font}font-size:14px;line-height:20px;color:#ffffff;padding-top:4px">Atlanta Christian Students</div>
</td></tr>
<tr><td align="center" style="padding:32px 24px">
<h1 class="ink" style="margin:0 0 8px;${font}font-size:24px;line-height:32px;font-weight:700;color:#222222">Verify your email</h1>
<p class="muted" style="margin:0 0 24px;${font}font-size:16px;line-height:24px;color:#575755">Enter this code in the app to finish creating your atlcs.app account.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td class="code ink" align="center" style="background:#eaeae6;border-radius:12px;padding:20px 0 20px 8px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:36px;line-height:44px;font-weight:700;letter-spacing:8px;color:#222222">${code}</td></tr>
</table>
<p class="muted" style="margin:16px 0 0;${font}font-size:14px;line-height:20px;color:#575755">The code works for 15 minutes.</p>
</td></tr>
</table>
<p class="muted" style="margin:20px 0 0;${font}font-size:13px;line-height:20px;color:#575755">If you did not sign up, you can ignore this email.</p>
</td></tr>
</table>
</body>
</html>`;
}
