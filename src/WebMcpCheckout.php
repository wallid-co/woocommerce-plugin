<?php

namespace WallidCommerceGateway;

final class WebMcpCheckout
{
    private const VERSION = '1.1.16-beta.3';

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
            self::VERSION,
            true
        );
        $settings = get_option('woocommerce_wallid_payment_settings', []);
        if (($settings['webmcp_orders'] ?? 'no') === 'yes') {
            wp_add_inline_script('wallid-webmcp-checkout', 'window.wallidWebMcpOrders = true;', 'before');
        }
        if (($settings['webmcp_diagnostics'] ?? 'no') === 'yes') {
            wp_enqueue_style('wallid-webmcp-diagnostics',
                plugins_url('assets/css/webmcp-diagnostics.css', dirname(__DIR__) . '/wallid-commerce-gateway.php'),
                [], self::VERSION);
            // Render before footer scripts so a blocked script is visible too.
            add_action('wp_footer', [self::class, 'diagnostics'], 5);
        }
    }

    public static function diagnostics()
    {
        ?>
        <details id="wallid-diagnostics">
            <summary>Wallid WebMCP <span data-state="summary">Waiting for script</span></summary>
            <div>
                <small>Checkout · <?php echo self::VERSION; ?></small>
                <p data-state="api">Checkout script has not started.</p>
                <?php foreach (['wallid_checkout_info', 'wallid_place_order'] as $name) : ?>
                    <section>
                        <strong><?php echo esc_html($name); ?></strong>
                        <span data-state="<?php echo esc_attr($name); ?>">Waiting</span>
                    </section>
                <?php endforeach; ?>
                <p aria-live="polite" data-state="calls">No calls on this page.</p>
                <ol data-state="history"></ol>
                <small>Last 8 calls since page load, including manual tests. Submitted means the form was sent for validation, not that payment succeeded.</small>
            </div>
        </details>
        <?php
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
