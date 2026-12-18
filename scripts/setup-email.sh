#!/usr/bin/env bash

set -euo pipefail

WORKER="atlcs"
DEFAULT_FROM="noreply@atlcs.app"

echo "=== ATLCS Email Setup ==="
echo

npx wrangler whoami

echo
read -rp "Cloudflare Account ID: " ACCOUNT_ID
read -rsp "Email Sending API Token: " API_TOKEN
echo
read -rp "Sender email [$DEFAULT_FROM]: " FROM_EMAIL

FROM_EMAIL="${FROM_EMAIL:-$DEFAULT_FROM}"

if [[ -z "$ACCOUNT_ID" || -z "$API_TOKEN" ]]; then
    echo "Error: Account ID and API token are required."
    exit 1
fi

echo
echo "Worker: $WORKER"
echo "Sender: $FROM_EMAIL"
echo
echo "Make sure you have saved your API token"
echo "in your password manager before continuing."

read -rp "Upload email configuration? [y/N]: " CONFIRM

if [[ "$CONFIRM" != "y" && "$CONFIRM" != "Y" ]]; then
    echo "Cancelled."
    exit 0
fi

echo "Configuring email account ID..."
printf '%s' "$ACCOUNT_ID" | \
    npx wrangler secret put ACS_FEEDBACK_EMAIL_ACCOUNT_ID --name "$WORKER"

echo "Configuring email API token..."
printf '%s' "$API_TOKEN" | \
    npx wrangler secret put ACS_FEEDBACK_EMAIL_TOKEN --name "$WORKER"

echo "Configuring sender address..."
printf '%s' "$FROM_EMAIL" | \
    npx wrangler secret put ACS_FEEDBACK_FROM --name "$WORKER"

unset API_TOKEN

echo
echo "=== Configured secrets ==="
npx wrangler secret list --name "$WORKER"

echo
echo "Email configuration uploaded successfully."
echo "Test password recovery at https://atlcs.app"
