<?php


namespace WallidCommerceGateway;

class PaymentNotification
{
    /**
     * Resolve a webhook payment ID to a WooCommerce order.
     *
     * @param mixed $payment_id
     * @return \WC_Order|false
     */
    private static function resolveOrderByPaymentId($payment_id)
    {
        if (!is_scalar($payment_id)) {
            return false;
        }

        $payment_id = trim((string) $payment_id);
        if ($payment_id === '') {
            return false;
        }

        $orders = wc_get_orders([
            'limit'      => 1,
            'return'     => 'objects',
            'type'       => 'shop_order',
            'status'     => array_keys(wc_get_order_statuses()),
            'meta_key'   => '_wallid_payment_id',
            'meta_value' => $payment_id,
        ]);

        if (!empty($orders) && $orders[0] instanceof \WC_Order) {
            return $orders[0];
        }

        return false;
    }

    /**
     * Send a JSON response and exit.
     *
     * @param int   $http_code HTTP status code
     * @param array $payload   Response payload
     */
    private static function sendJsonResponse($http_code, array $payload)
    {
        http_response_code($http_code);
        header('Content-Type: application/json');
        echo json_encode($payload);
        exit;
    }

    /**
     * Send JSON error response and exit.
     *
     * @param int    $http_code HTTP status code
     * @param string $error     Error type/code
     * @param string $message   Human-readable message
     */
    private static function sendJsonError($http_code, $error, $message)
    {
        self::sendJsonResponse($http_code, [
            'error'   => $error,
            'message' => $message,
        ]);
    }

    /**
     * Resolve a webhook order reference to a WooCommerce order.
     *
     * Supports normal numeric WooCommerce order IDs and common custom
     * order number meta keys used by order-number plugins.
     *
     * @param mixed $order_reference Order ID or custom order number
     * @return \WC_Order|false
     */
    private static function resolveOrder($order_reference)
    {
        if (!is_scalar($order_reference)) {
            return false;
        }

        $order_reference = trim((string) $order_reference);

        if ($order_reference === '') {
            return false;
        }

        // Keep the normal WooCommerce numeric-ID path intact.
        if (ctype_digit($order_reference)) {
            $order = wc_get_order((int) $order_reference);
            if ($order instanceof \WC_Order) {
                return $order;
            }
        }

        $meta_keys = [
            '_alg_wc_full_custom_order_number',
            '_order_number_formatted',
            '_order_number',
            '_wcj_order_number',
        ];

        foreach ($meta_keys as $meta_key) {
            $orders = wc_get_orders([
                'limit'      => 1,
                'return'     => 'objects',
                'type'       => 'shop_order',
                'status'     => array_keys(wc_get_order_statuses()),
                'meta_key'   => $meta_key,
                'meta_value' => $order_reference,
            ]);

            if (!empty($orders) && $orders[0] instanceof \WC_Order) {
                return $orders[0];
            }
        }

        return false;
    }

    public static function process($terminal_id, $terminal_secret)
    {
        global $woocommerce;

        // Get raw request body for signature verification
        $raw_body = file_get_contents('php://input');

        // Validate webhook signature
        if (!self::validateSignature($raw_body, $terminal_secret)) {
            wallid_log('Wallid webhook: Invalid signature', 'error');
            self::sendJsonError(401, 'Webhook validation failed', 'Invalid signature');
        }

        $data = json_decode($raw_body, true);
        if (!is_array($data)) {
            self::sendJsonError(400, 'Bad request', 'Invalid JSON payload');
        }

        if (!isset($data['status'])) {
            wallid_log('Wallid webhook: Status not in data', 'warning');
            self::sendJsonError(400, 'Bad request', 'Missing required field: status');
        }
        if (!isset($data['order_id'])) {
            wallid_log('Wallid webhook: Order ID not in data', 'warning');
            self::sendJsonError(400, 'Bad request', 'Missing required field: order_id');
        }

        $order_number = $data['order_id'];
        $status = $data['status'];
        $amount = isset($data['amount']) ? $data['amount'] : '';
        $webhook_payment_id = '';
        if (isset($data['paymentId'])) {
            $webhook_payment_id = trim((string) $data['paymentId']);
        } elseif (isset($data['payment_id'])) {
            $webhook_payment_id = trim((string) $data['payment_id']);
        }

        $order = self::resolveOrder($order_number);
        if ((!$order || !($order instanceof \WC_Order)) && $webhook_payment_id !== '') {
            $order = self::resolveOrderByPaymentId($webhook_payment_id);
        }

        if (!$order || !($order instanceof \WC_Order)) {
            wallid_log('Wallid webhook: Order not found for order reference ' . $order_number, 'warning');
            self::sendJsonError(404, 'Order not found', 'No WooCommerce order found for the given order_id');
        }

        $orderId = $order->get_id();
        $stored_payment_id = (string) $order->get_meta('_wallid_payment_id');
        if ($webhook_payment_id !== '' && $stored_payment_id !== '' && !hash_equals($stored_payment_id, $webhook_payment_id)) {
            wallid_log('Wallid webhook: Payment ID mismatch for order ' . $orderId, 'warning');
            self::sendJsonError(400, 'Bad request', 'Payment ID mismatch');
        }

        // Only an explicit check result updates the order's historical label.
        // An omitted/empty status means no check and must not erase old results.
        $age_status = $data['age_verification_status'] ?? '';
        if (in_array($age_status, ['approved', 'not_approved', 'not_verified'], true)) {
            $order->update_meta_data('_wallid_age_verification_status', $age_status);
            if (isset($data['age_verification_result']) && is_string($data['age_verification_result'])) {
                $order->update_meta_data('_wallid_age_verification_result', $data['age_verification_result']);
            } else {
                $order->delete_meta_data('_wallid_age_verification_result');
            }
            $order->save_meta_data();
        }

        wallid_log('Wallid webhook: Received — status=' . $status . ', order_id=' . $order_number, 'debug');

        $order->add_order_note("WALLID: Order found, processing the webhook with status " . $status, 0);

        if ($status == 'sent') {
            wallid_log('Wallid webhook: Status is sent, updating order to payment-sent', 'debug');
            
            $order->update_status('payment-sent', __('Payment Sent (Status: sent)', 'wall-id-pay-by-bank'));
            
            self::sendJsonResponse(200, [
                'message' => 'Status updated to payment-sent',
                'status'  => 'sent',
            ]);
        }

        if ($status == 'paid') {
            $order->add_order_note("WooCommerce Default Order ID {$orderId}", 0);
            $order->add_order_note("WooCommerce Order Number (wallid Reference): {$order_number}", 0);
            $order->add_order_note("Wallid Net Amount £{$amount}", 0);
            if ($woocommerce && isset($woocommerce->cart) && $woocommerce->cart) {
                $woocommerce->cart->empty_cart();
            }

            if (isset($data['reference']) && trim((string) $data['reference']) !== '') {
                $reference = trim((string) $data['reference']);
                $order->payment_complete($reference);
                $order->add_order_note("Wallid Reference {$reference}", 0);
            } else {
                $order->payment_complete();
                $order->add_order_note("Wallid paid webhook received without transaction reference.", 0);
            }

            wallid_log('Wallid webhook: Payment completed — order=' . $orderId . ', reference=' . ($reference ?? 'none'), 'debug');
        }
        if ($status == 'failed') {
            $order->add_order_note("WooCommerce Default Order ID {$orderId}", 0);
            $order->add_order_note("WooCommerce Order Number (Wallid Reference): {$order_number}", 0);
            $order->add_order_note("The payment has been failed", 0);

            if (isset($data['reference'])) {
                $reference = $data['reference'];
                $order->set_transaction_id($reference);
                $order->add_order_note("Wallid Reference {$reference}", 0);
            }

            $order->cancel_order();

            wallid_log('Wallid webhook: Payment failed — order=' . $orderId, 'debug');
        }

        self::sendJsonResponse(200, [
            'message' => 'Webhook processed',
            'status' => $status,
            'order_id' => $order_number,
        ]);
    }

    /**
     * Validate HMAC SHA256 signature using the terminal secret.
     *
     * @param string      $raw_body         Raw request body used as HMAC payload
     * @param string      $terminal_secret  Terminal secret for signature verification
     * @param string|null $signature_header Optional explicit signature header value
     * @return bool True if signature is valid, false otherwise
     */
    public static function validateSignature($raw_body, $terminal_secret, $signature_header = null)
    {
        if ($signature_header === null || $signature_header === '') {
            if (isset($_SERVER['HTTP_X_WALLID_SIGNATURE'])) {
                $signature_header = sanitize_text_field(wp_unslash($_SERVER['HTTP_X_WALLID_SIGNATURE']));
            } elseif (isset($_SERVER['HTTP_X_WEBHOOK_SIGNATURE'])) {
                $signature_header = sanitize_text_field(wp_unslash($_SERVER['HTTP_X_WEBHOOK_SIGNATURE']));
            } else {
                $signature_header = '';
            }
        }

        if (empty($signature_header)) {
            wallid_log('Wallid webhook: Signature header missing', 'warning');
            return false;
        }

        if (empty($terminal_secret)) {
            wallid_log('Wallid webhook: Terminal secret not configured', 'error');
            return false;
        }

        $expected_signature = hash_hmac('sha256', (string) $raw_body, $terminal_secret);

        if (!hash_equals($expected_signature, $signature_header)) {
            wallid_log('Wallid webhook: Signature mismatch', 'warning');
            return false;
        }

        return true;
    }

}
