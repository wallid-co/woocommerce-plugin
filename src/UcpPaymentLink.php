<?php

namespace WallidCommerceGateway;

defined('ABSPATH') || exit;

/** Present the buyer's hosted payment link only after Woo has persisted its UCP hand-off. */
final class UcpPaymentLink
{
    public static function filter($response, $server, $request)
    {
        $complete = $request->get_method() === 'POST';
        $pattern = '~^/wc/ucp/v1/checkout-sessions/[\w.-]+' . ($complete ? '/complete' : '') . '/?$~D';
        if ((!$complete && $request->get_method() !== 'GET')
            || !preg_match($pattern, $request->get_route())
            || !($response instanceof \WP_REST_Response) || $response->get_status() !== 200) {
            return $response;
        }

        $data = $response->get_data();
        if (($data['status'] ?? '') !== 'requires_escalation'
            || ($data['ucp']['status'] ?? '') !== 'success'
            || !is_string($data['continue_url'] ?? null)) {
            return $response;
        }

        try {
            $url = self::resolve($data['continue_url'], $complete);
            if ($url) {
                $data['continue_url'] = $url;
                foreach ($data['messages'] ?? [] as $i => $message) {
                    if (($message['code'] ?? '') === 'ESCALATION_REQUIRED') {
                        $data['messages'][$i]['content'] = 'Order created, awaiting payment. Share continue_url with the buyer in chat to pay via Wallid. Only the buyer authorises payment.';
                    }
                }
                $response->set_data($data);
                $response->header('Cache-Control', 'private, no-store');
            }
        } catch (\Throwable $e) {
            wallid_log('UCP payment link unavailable. Retaining WooCommerce checkout.', 'warning');
        }
        return $response;
    }

    private static function payable($order, string $url): bool
    {
        return $order && $order->has_status('pending') && $order->needs_payment()
            && hash_equals($order->get_checkout_payment_url(), $url)
            && (!$order->get_payment_method() || $order->get_payment_method() === 'wallid_payment');
    }

    private static function resolve(string $original, bool $complete): ?string
    {
        // Use only Woo's successful response, never an order id supplied by the caller.
        parse_str((string) wp_parse_url($original, PHP_URL_QUERY), $args);
        if (!is_string($args['key'] ?? null) || empty($args['key']) || ($args['pay_for_order'] ?? '') !== 'true') {
            return null;
        }
        $id = wc_get_order_id_by_order_key($args['key']);
        $order = $id ? wc_get_order($id) : false;
        if (!self::payable($order, $original)) {
            return null;
        }

        $stamp = $order->get_currency() . ':' . $order->get_total();
        $attempt = $order->get_meta('_wallid_ucp_attempt');
        if ($attempt) {
            $url = $order->get_meta('_wallid_payment_url');
            return $attempt === $stamp && $order->get_meta('_wallid_payment_id') && self::valid($url) ? $url : null;
        }
        if (!$complete || $order->get_meta('_wallid_payment_id') || $order->get_total() < 0.50) {
            return null;
        }

        $gateways = WC()->payment_gateways()->get_available_payment_gateways();
        $gateway = $gateways['wallid_payment'] ?? null;
        if (!$gateway instanceof WallidPaymentGateway
            || (!$order->get_payment_method() && array_key_first($gateways) !== 'wallid_payment')) {
            return null;
        }

        return self::createLink($id, $original, $stamp, $gateway);
    }

    private static function createLink($id, string $original, string $stamp, WallidPaymentGateway $gateway): ?string
    {
        $lock = 'wallid_ucp_' . (int) $id;
        if (!add_option($lock, 1, '', false)) {
            return null;
        }
        try {
            // Re-read under lock. Persist the attempt before I/O, even on ambiguous timeouts.
            $order = wc_get_order($id);
            if (!self::payable($order, $original)
                || $order->get_meta('_wallid_ucp_attempt') || $order->get_meta('_wallid_payment_id')
                || $stamp !== $order->get_currency() . ':' . $order->get_total()) {
                return null;
            }
            $order->set_payment_method($gateway);
            $order->update_meta_data('_wallid_ucp_attempt', $stamp);
            $order->save();
            $result = $gateway->process_payment($id);
            if (($result['result'] ?? '') === 'success' && self::valid($result['redirect'] ?? null)) {
                return $result['redirect'];
            }
            wallid_log('UCP payment creation failed for order ' . (int) $id, 'warning');
            return null;
        } finally {
            delete_option($lock);
        }
    }

    private static function valid($url): bool
    {
        return is_string($url) && preg_match('~^https://pay\.wallid\.co/?\?data=[A-Za-z0-9%_+=/-]+$~D', $url) === 1;
    }
}
