<?php

namespace WallidCommerceGateway;

final class WebMcpCheckout
{
    public static function init()
    {
        $settings = get_option('woocommerce_wallid_payment_settings', []);
        if (($settings['webmcp_preview'] ?? 'no') !== 'yes') {
            return;
        }
        add_action('wp_enqueue_scripts', [self::class, 'enqueue']);
        // Also runs when WooCommerce replaces the classic payment fragment via AJAX.
        add_action('woocommerce_review_order_after_submit', [self::class, 'classic_snapshot']);
    }

    public static function enqueue()
    {
        if (!is_checkout() || is_wc_endpoint_url()) {
            return;
        }
        wp_enqueue_script(
            'wallid-webmcp-checkout',
            plugins_url('assets/js/wallid-webmcp.js', dirname(__DIR__) . '/wallid-commerce-gateway.php'),
            ['jquery'],
            '1.1.16-beta.2',
            true
        );
        $settings = get_option('woocommerce_wallid_payment_settings', []);
        if (($settings['webmcp_orders'] ?? 'no') === 'yes') {
            wp_add_inline_script('wallid-webmcp-checkout', 'window.wallidWebMcpOrders = true;', 'before');
        }
    }

    public static function classic_snapshot()
    {
        if (!WC()->cart) {
            return;
        }
        printf('<span hidden data-wallid-quote data-total="%s" data-currency="%s"></span>',
            esc_attr(wc_format_decimal(WC()->cart->get_total('edit'), wc_get_price_decimals())),
            esc_attr(get_woocommerce_currency())
        );
    }
}
