# Reading Billing and Usage

E-Code credit balances, credit packs, organization overage limits and resource estimates use USD. Subscription prices retain EUR. Display formatting converts cents to currency units only. Provider funds remain separate even when a member supplies a provider key. An unavailable balance or subscription is different from a reported zero.

The Usage total comes from the resource breakdown. With credit debits explicitly disabled, the page labels the projection as unbilled. This describes the estimate only. The flags describe the current configuration and cannot establish whether any historical record was charged. When credits are enabled, even alongside the preview flag, the estimate remains separate from invoices. A missing debit flag means the status is unknown.

The token card uses the two monthly quota counters. It never infers tokens from message counts, prices, the recent events list or the number of checkpoints. An absent or invalid counter makes the total unavailable. A reported zero is valid. Quota periods and the resource breakdown can cover different windows. Neither panel certifies provider usage.

## Review checklist

- Check both languages with zero E-Code credits, external AI allowed and a paid subscription. Verify the wallet and subscription use separate currencies.
- Check the estimate with debits disabled, enabled and unknown. Verify that no estimate is described as a confirmed charge.
- Omit one token counter while supplying recent events. Verify that the missing count and total remain unavailable.
- Deny billing access and fail the credits request. Verify that fallback values are hidden and the retry remains available.
- Compare the spend bar immediately below and at each alert threshold. The label displays whole percentages reached. Organization thresholds do not establish a per-generation cap.

These presentation changes do not alter metering, checkout, limits, entitlements or ledger history.

## Invoice links

The invoice list offers a ZIP when at least one listed invoice has a PDF link.
The label refers to available PDFs because hosted-only invoices are excluded
from the archive. The list can still offer a hosted invoice link without a PDF.
An empty, unavailable or restricted list offers no archive. Link availability
does not confirm that a remote file can still be downloaded.
