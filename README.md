# Wallid Pay By Bank for WooCommerce

Wallid Plugin enables merchants to accept account-to-account payments in WooCommerce using Open Banking. Customers pay directly from their bank account to the merchant’s bank account, without using debit or credit cards.

License: `GPL-3.0-or-later`

## Installation

1. Download the Wallid Pay by Bank plugin as a ZIP file.
2. In your WordPress admin dashboard, go to Plugins → Add New → Upload Plugin.
3. Upload the ZIP file, install the plugin, and activate it.

## Account Setup

4. Create a merchant account at https://www.getwallid.co.uk.
5. Once your profile is complete, contact Wallid via live chat in the Merchant Portal or by email at support@corp.wallid.co to request account activation.
6. After verification, Wallid will provide your Client ID and Secret Key. Account activation may take several hours.

## Plugin Configuration

7. In your WordPress admin dashboard, go to WooCommerce → Settings → Payments → Wallid Pay by Bank.
8. Enter your Client ID and Secret Key, save the settings, and enable the payment method.

## Testing

9. Place a test order with a small amount to confirm that payments are processed correctly.
10. (Optional) Test the instant refund flow for the test payment via the Merchant Portal at https://www.getwallid.co.uk 

## Staging preview: read the checkout total from a chat

`1.1.16-beta.1` adds one opt-in WebMCP tool, `wallid_checkout_info()`. It only reads Wallid availability and the current checkout total/currency. It cannot place an order, create a payment or return a bank link. Payment endpoints and the normal checkout UI are unchanged.

1. On a **staging** store, back up the installed plugin and upload the preview ZIP via **Plugins → Add New → Upload Plugin → Replace current with uploaded**. The ZIP uses the release directory `wallid-commerce-gateway`; verify it matches your installed directory rather than activating two copies. Do not use the GitHub source-code ZIP.
2. Open **WooCommerce → Settings → Payments → Wallid**, check **WebMCP preview** and save. Use an enabled and configured Wallid gateway to test a positive result.
3. Open an **HTTPS** checkout with a non-empty cart in the browser context of the chat client. Sign in manually if required. Ask: *“Can I pay by bank, and what is my current total including delivery? Do not place an order.”*
4. Check for an actual `wallid_checkout_info` invocation in the client or the page console (`[Wallid WebMCP] wallid_checkout_info invoked`). Compare the result to the displayed total, change delivery, wait for the recalculation, and ask again. Test both Blocks and classic checkout. A correct answer obtained only from the visible page is not proof of WebMCP support.
5. The tool returns `{available:true,total:"0.60",currency:"GBP"}`, `{available:false}` or `{status:"not_ready"}`. It sends no requests to a model provider. A compatible client is required; ordinary checkout must still work when WebMCP is absent or registration is denied. No need to submit the checkout or enter banking details to test this preview.
6. To roll back, uncheck **WebMCP preview** and reload the checkout, or reinstall the previous ZIP. No order data or schema migration is involved.

Developer checks: `node --test tests/webmcp-checkout.test.cjs` and `php tests/webmcp-checkout.php`. To package a committed preview without publishing a tag:

```sh
git archive --format=zip --prefix=wallid-commerce-gateway/ -o wallid-commerce-gateway-preview.zip HEAD -- assets languages src index.php wallid-commerce-gateway.php readme.txt LICENSE
```
