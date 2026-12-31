<?php

namespace WallidCommerceGateway;

use WP_REST_Server;
use WP_REST_Request;
use WP_REST_Response;
use WC_Order;

class ReorderException extends \Exception
{
    protected $error_code;

    public function __construct($message, $error_code, $code = 0, \Throwable $previous = null)
    {
        $this->error_code = $error_code;
        parent::__construct($message, $code, $previous);
    }

    public function getErrorCode()
    {
        return $this->error_code;
    }
}

class ReorderApi
{
    public static function init()
    {
        add_action('rest_api_init', [__CLASS__, 'register_routes']);
        add_filter('rest_authentication_errors', [__CLASS__, 'allow_signed_rest_access'], 999);
    }

    /**
     * Security plugins often block unauthenticated /wp-json/* with rest_cannot_access.
     * Wallid routes are authorized by HMAC in check_permission, not WP login.
     *
     * @param mixed $result
     * @return mixed
     */
    public static function allow_signed_rest_access($result)
    {
        if (!is_wp_error($result) || $result->get_error_code() !== 'rest_cannot_access'
            || !self::is_wallid_rest_request()) {
            return $result;
        }

        return true;
    }

    /**
     * @return bool
     */
    private static function is_wallid_rest_request()
    {
        $route = $GLOBALS['wp']->query_vars['rest_route'] ?? '';
        if (!is_string($route)) {
            return false;
        }
        $method = $_SERVER['REQUEST_METHOD'] ?? '';
        return ($method === 'GET' && preg_match('~^/wallid/v1/order(?:/[0-9]+)?/?$~D', $route))
            || ($method === 'POST' && preg_match('~^/wallid/v1/reorder/?$~D', $route));
    }

    public static function register_routes()
    {
        register_rest_route('wallid/v1', '/reorder', [
            'methods'  => WP_REST_Server::CREATABLE,
            'callback' => [__CLASS__, 'handle_reorder'],
            'permission_callback' => [__CLASS__, 'check_permission'],
        ]);

        register_rest_route('wallid/v1', '/order', [
            'methods'  => WP_REST_Server::READABLE,
            'callback' => [__CLASS__, 'handle_get_order'],
            'permission_callback' => [__CLASS__, 'check_permission'],
        ]);

        register_rest_route('wallid/v1', '/order/(?P<order_id>\d+)', [
            'methods'  => WP_REST_Server::READABLE,
            'callback' => [__CLASS__, 'handle_get_order'],
            'permission_callback' => [__CLASS__, 'check_permission'],
        ]);
    }

    public static function check_permission(WP_REST_Request $request)
    {
        $settings = get_option('woocommerce_wallid_payment_settings', []);
        $terminal_secret = isset($settings['terminal_secret']) ? $settings['terminal_secret'] : '';

        $signature_header = $request->get_header('x-wallid-signature');
        if (empty($signature_header)) {
            $signature_header = $request->get_header('x-webhook-signature');
        }

        // Authenticate the same order identifier the route handler will consume.
        $id = $request->get_param('order_id');
        $body = (string) $request->get_body();
        $params = $request->get_method() === 'POST' ? json_decode($body, true) : $request->get_url_params();
        $bound = $params['order_id'] ?? null;
        if ((!is_string($id) && !is_int($id)) || !preg_match('/^[1-9][0-9]*$/D', (string) $id)
            || (string) (int) $id !== (string) $id
            || ($request->get_method() === 'GET' && $body !== '')
            || ($request->get_method() === 'POST' && $bound === null)
            || ($bound !== null && (!is_scalar($bound) || (string) $id !== (string) $bound))
            || !PaymentNotification::validateSignature(self::get_signature_payload($request), $terminal_secret, $signature_header)) {
            return new \WP_Error(
                'invalid_signature',
                'Invalid signature',
                ['status' => 401]
            );
        }

        return true;
    }

    /**
     * Payload used for HMAC signature.
     * POST: raw JSON body (same as wc-api/wallid).
     * GET: compact JSON {"order_id":123} so the signature is never empty.
     *
     * @param WP_REST_Request $request
     * @return string
     */
    private static function get_signature_payload(WP_REST_Request $request)
    {
        $body = (string) $request->get_body();
        if ($body !== '') {
            return $body;
        }

        return wp_json_encode([
            'order_id' => (int) $request->get_param('order_id'),
        ]);
    }

    public static function handle_reorder(WP_REST_Request $request)
    {
        $order_id = $request->get_param('order_id');

        if (!$order_id) {
            return new WP_REST_Response([
                'error_code' => 'missing_order_id',
                'message' => 'order_id is required'
            ], 400);
        }

        try {
            $result = self::create_reorder_checkout($order_id);
            return new WP_REST_Response($result, 200);
        } catch (ReorderException $e) {
            return new WP_REST_Response([
                'error_code' => $e->getErrorCode(),
                'message' => $e->getMessage()
            ], 400);
        } catch (\Exception $e) {
            return new WP_REST_Response([
                'error_code' => 'internal_error',
                'message' => $e->getMessage()
            ], 400);
        }
    }

    public static function handle_get_order(WP_REST_Request $request)
    {
        $order_id = $request->get_param('order_id');

        if (!$order_id) {
            return new WP_REST_Response([
                'error_code' => 'missing_order_id',
                'message' => 'order_id is required'
            ], 400);
        }

        try {
            return new WP_REST_Response([
                'order' => self::get_order_payload($order_id),
            ], 200);
        } catch (ReorderException $e) {
            return new WP_REST_Response([
                'error_code' => $e->getErrorCode(),
                'message' => $e->getMessage()
            ], 400);
        } catch (\Exception $e) {
            return new WP_REST_Response([
                'error_code' => 'internal_error',
                'message' => $e->getMessage()
            ], 400);
        }
    }

    /**
     * Format an existing WooCommerce order into the API payload.
     *
     * @param int $order_id
     * @return array
     * @throws ReorderException
     */
    public static function get_order_payload($order_id)
    {
        $order = wc_get_order($order_id);

        if (!$order) {
            throw new ReorderException('Order not found', 'order_not_found');
        }

        $payload = self::format_order($order, 'original_order');
        // Only expose contact details on the signed order lookup, not prepared checkouts.
        $payload['billing_email'] = $order->get_billing_email();
        $payload['store_name'] = wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES);

        return $payload;
    }

    /**
     * Build the shared order JSON structure.
     *
     * @param \WC_Order $order
     * @param string    $price_basis original_order|current_checkout
     * @return array
     */
    public static function format_order($order, $price_basis = 'original_order')
    {
        $cart_items = [];
        foreach ($order->get_items() as $item) {
            $product = $item->get_product();
            $image_id = $product ? $product->get_image_id() : 0;
            $image_url = $image_id ? wp_get_attachment_url($image_id) : null;

            $variant_label = null;
            if ($item->get_variation_id() && $product && function_exists('wc_get_formatted_variation')) {
                $variant_label = wc_get_formatted_variation($product, true);
                if (empty($variant_label)) {
                    $variant_label = null;
                }
            }

            $cart_items[] = [
                'product_id' => $item->get_product_id(),
                'variation_id' => $item->get_variation_id(),
                'sku' => $product ? $product->get_sku() : '',
                'name' => $item->get_name(),
                'variant_label' => $variant_label,
                'quantity' => $item->get_quantity(),
                'unit_price' => (float) $order->get_item_subtotal($item, false),
                'line_total' => (float) $item->get_total(),
                'image_url' => $image_url ? $image_url : null,
            ];
        }

        return [
            'order_id' => $order->get_id(),
            'status' => $order->get_status(),
            'currency' => $order->get_currency(),
            'price_basis' => $price_basis,
            'shipping_address' => [
                'address_1' => $order->get_shipping_address_1(),
                'address_2' => $order->get_shipping_address_2(),
                'city' => $order->get_shipping_city(),
                'state' => $order->get_shipping_state(),
                'postcode' => $order->get_shipping_postcode(),
                'country' => $order->get_shipping_country(),
            ],
            'cart_items' => $cart_items,
            'totals' => [
                'subtotal' => (float) $order->get_subtotal(),
                'tax' => (float) $order->get_total_tax(),
                'shipping' => (float) $order->get_shipping_total(),
                'total' => (float) $order->get_total(),
            ],
        ];
    }

    /**
     * Create a new reorder checkout from an existing paid order.
     *
     * @param int $order_id The ID of the original paid order.
     * @return array Array containing new_order_id and payment_url or checkout_url.
     * @throws ReorderException If validations fail.
     * @throws \Exception For general errors.
     */
    public static function create_reorder_checkout($order_id)
    {
        $order = wc_get_order($order_id);

        if (!$order) {
            throw new ReorderException('Order not found', 'order_not_found');
        }

        if (!$order->is_paid()) {
            throw new ReorderException('Original order is not paid', 'order_not_paid');
        }

        $items = $order->get_items();

        // Validate items
        foreach ($items as $item) {
            $product = $item->get_product();

            if (!$product) {
                throw new ReorderException(sprintf('Product %s no longer exists', $item->get_name()), 'product_not_found');
            }

            if ($product->get_status() !== 'publish' || !$product->is_purchasable()) {
                throw new ReorderException(sprintf('Product %s is no longer available for purchase', $product->get_name()), 'product_unavailable');
            }

            if (!$product->is_in_stock()) {
                throw new ReorderException(sprintf('Product %s is out of stock', $product->get_name()), 'out_of_stock');
            }

            if ($product->managing_stock() && $product->get_stock_quantity() < $item->get_quantity()) {
                throw new ReorderException(sprintf('Not enough stock for product %s', $product->get_name()), 'not_enough_stock');
            }
        }

        // Create new order
        $new_order = wc_create_order([
            'customer_id' => $order->get_customer_id(),
        ]);

        foreach ($items as $item) {
            $product = $item->get_product();
            $new_order->add_product($product, $item->get_quantity());
        }

        // Copy shipping methods so totals include shipping
        foreach ($order->get_shipping_methods() as $shipping_item) {
            $new_shipping = new \WC_Order_Item_Shipping();
            $new_shipping->set_method_title($shipping_item->get_method_title());
            $new_shipping->set_method_id($shipping_item->get_method_id());
            $new_shipping->set_total($shipping_item->get_total());
            $new_order->add_item($new_shipping);
        }

        $new_order->set_address($order->get_address('billing'), 'billing');
        $new_order->set_address($order->get_address('shipping'), 'shipping');
        $new_order->set_payment_method('wallid_payment');
        $new_order->calculate_totals();

        $settings = get_option('woocommerce_wallid_payment_settings', []);
        $terminal_id = isset($settings['terminal_id']) ? $settings['terminal_id'] : '';
        $terminal_secret = isset($settings['terminal_secret']) ? $settings['terminal_secret'] : '';

        $payment_result = PaymentProcess::process($new_order->get_id(), $terminal_id, $terminal_secret);
        $payment_url = $payment_result['result'] === 'success' ? $payment_result['redirect'] : $new_order->get_checkout_payment_url();
        $payment_id = $payment_result['result'] === 'success' ? $payment_result['paymentId'] : null;

        return [
            'prepared_order' => self::format_order($new_order, 'current_checkout'),
            'payment_url' => $payment_url,
            'payment_id' => $payment_id,
        ];
    }
}
