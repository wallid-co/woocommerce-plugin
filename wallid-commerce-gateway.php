<?php
/**
 * Plugin Name:       WALL ID Pay By Bank
 * Plugin URI:        https://wallid.co
 * Description:       Wallid enables merchants to accept account-to-account payments in WooCommerce using Open Banking.
 * Version:           1.2.0
 * Requires at least: 5.8
 * Requires PHP:      7.4
 * Author:            Wallid
 * Text Domain:       wall-id-pay-by-bank
 * License:           GPL v3 or later
 * License URI:       https://www.gnu.org/licenses/gpl-3.0.html
 * 
 * 
 * Wallid Plugin is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * any later version.
 * 
 * Wallid Plugin is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 * 
 * You should have received a copy of the GNU General Public License
 * along with Wallid Plugin. If not, see https://www.gnu.org/licenses/gpl-3.0.html.
 */
if (!defined('ABSPATH')) {
    exit;
}

function wallid_woocommerce_stripe_missing_wc_notice()
{
    echo '<div class="error"><p><strong>Wallid requires WooCommerce to be installed and active. You can download <a href="https://woocommerce.com/" target="_blank">WooCommerce</a> from here.</strong></p></div>';
}


function woocommerce_gateway_wallid_init()
{
    if (!class_exists('WooCommerce')) {
        add_action('admin_notices', 'wallid_woocommerce_stripe_missing_wc_notice');
        return;
    }

    // Load required classes only after WooCommerce is available
    $plugin_path = plugin_dir_path(__FILE__);
    require_once $plugin_path . 'src/WallidLogger.php';
    require_once $plugin_path . 'src/WallidApiClient.php';
    require_once $plugin_path . 'src/AdminPortalOptions.php';
    require_once $plugin_path . 'src/AdminPortalUI.php';
    require_once $plugin_path . 'src/CheckoutIcon.php';
    require_once $plugin_path . 'src/PaymentProcess.php';
    require_once $plugin_path . 'src/PaymentNotification.php';
    require_once $plugin_path . 'src/WallidPaymentGateway.php';
    require_once $plugin_path . 'src/WebMcpCheckout.php';
    \WallidCommerceGateway\WebMcpCheckout::init();
    require_once $plugin_path . 'src/UcpPaymentLink.php';
    add_filter('rest_post_dispatch', [\WallidCommerceGateway\UcpPaymentLink::class, 'filter'], 10, 3);
    require_once $plugin_path . 'src/ReorderApi.php';
    \WallidCommerceGateway\ReorderApi::init();


    add_action('wp_enqueue_scripts', ['WallidCommerceGateway\\CheckoutIcon', 'enqueue_styles']);

    // Register webhook receiver at bootstrap level so callback handling is
    // always available, regardless of gateway instantiation timing.
    add_action('woocommerce_api_wallid', 'wallid_handle_wc_api_webhook');
    function wallid_handle_wc_api_webhook()
    {
        $settings = get_option('woocommerce_wallid_payment_settings', []);
        $terminal_id = isset($settings['terminal_id']) ? $settings['terminal_id'] : '';
        $terminal_secret = isset($settings['terminal_secret']) ? $settings['terminal_secret'] : '';
        \WallidCommerceGateway\PaymentNotification::process($terminal_id, $terminal_secret);
    }
    
    // Load Blocks integration if WooCommerce Blocks is active
    if (class_exists('Automattic\WooCommerce\Blocks\Payments\Integrations\AbstractPaymentMethodType')) {
        require_once $plugin_path . 'src/WallidBlocksIntegration.php';
    }

    add_filter('woocommerce_payment_gateways', 'addWallidPaymentGateway', 10, 1);
    function addWallidPaymentGateway($gateways)
    {
        // Check if class exists before adding
        if (class_exists('WallidCommerceGateway\\WallidPaymentGateway')) {
            $gateways[] = 'WallidCommerceGateway\\WallidPaymentGateway';
        }
        return $gateways;
    }
    
    // Register Blocks integration for WooCommerce Blocks
    if (class_exists('Automattic\WooCommerce\Blocks\Payments\Integrations\AbstractPaymentMethodType')) {
        add_action('woocommerce_blocks_payment_method_type_registration', 'wallid_register_blocks_integration');
        function wallid_register_blocks_integration($payment_method_registry)
        {
            if (class_exists('WallidCommerceGateway\\WallidBlocksIntegration')) {
                $payment_method_registry->register(new \WallidCommerceGateway\WallidBlocksIntegration());
            }
        }
    }
}


add_action('woocommerce_admin_order_data_after_order_details', 'wallid_display_age_verification_badge');
function wallid_display_age_verification_badge($order)
{
    $status = $order->get_meta('_wallid_age_verification_status');
    $text = $order->get_meta('_wallid_age_verification_result');

    if (empty($status)) {
        return; // No age data present
    }

    if ($status === 'approved') {
        $icon = '🟢';
        $message = $text ?: __('Approved', 'wall-id-pay-by-bank');
    } elseif ($status === 'not_approved') {
        $icon = '🔴';
        $message = $text ?: __('Not Approved', 'wall-id-pay-by-bank');
    } else {
        $icon = '🟠';
        $message = $text ?: __('Not Verified', 'wall-id-pay-by-bank');
    }

    echo '<br class="clear" />';
    echo '<div class="wallid-age-badge" style="margin-top: 15px; clear: both;">';
    echo '<h4>' . __('Age Verification', 'wall-id-pay-by-bank') . '</h4>';
    echo '<p style="margin-bottom: 0;">';
    echo '<span style="display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border-radius: 4px; background: #f0f0f1; border: 1px solid #c3c4c7; font-weight: 600; color: #3c434a;">';
    echo '<span>' . $icon . '</span> <span>' . esc_html($message) . '</span>';
    echo '</span>';
    echo '</p>';
    echo '</div>';
}

// --- Age Verification Column & Filter ---

// 1. Add Column
function wallid_add_age_verification_column($columns) {
    global $wpdb;

    // Check if there are any orders with age verification status (HPOS only)
    $has_age_verification_data = false;

    $hpos_table = $wpdb->prefix . 'wc_orders_meta';
    // Check if HPOS table exists
    if ($wpdb->get_var("SHOW TABLES LIKE '$hpos_table'") === $hpos_table) {
        $query = $wpdb->prepare("SELECT COUNT(id) FROM {$hpos_table} WHERE meta_key = %s LIMIT 1", '_wallid_age_verification_status');
        $count = $wpdb->get_var($query);
        $has_age_verification_data = ($count > 0);
    }

    // Only add column if there's at least one order with age verification data
    if ($has_age_verification_data) {
        $columns['wallid_age_verification'] = __('Age Verification', 'wall-id-pay-by-bank');
    }

    return $columns;
}
add_filter('manage_woocommerce_page_wc-orders_columns', 'wallid_add_age_verification_column');

// 2. Populate Column
function wallid_populate_age_verification_column($column, $order_id) {
    if ('wallid_age_verification' === $column) {
        $order = wc_get_order($order_id);
        if (!$order) return;

        if ($order->get_payment_method() !== 'wallid_payment') {
            echo '<span style="color: #a7aaad;">-</span>';
            return;
        }

        $status = $order->get_meta('_wallid_age_verification_status');
        if (empty($status)) {
            echo '<span style="color: #a7aaad;">-</span>';
            return;
        }

        if ($status === 'approved') {
            echo '<span style="color: green; font-weight: 500;">🟢 ' . __('Approved', 'wall-id-pay-by-bank') . '</span>';
        } elseif ($status === 'not_approved') {
            echo '<span style="color: red; font-weight: 500;">🔴 ' . __('Not Approved', 'wall-id-pay-by-bank') . '</span>';
        } else {
            echo '<span style="color: orange; font-weight: 500;">🟠 ' . __('Not Verified', 'wall-id-pay-by-bank') . '</span>';
        }
    }
}
add_action('manage_woocommerce_page_wc-orders_custom_column', 'wallid_populate_age_verification_column', 10, 2);

// 3. Add Filter Dropdown
function wallid_add_age_verification_filter() {
    global $wpdb;
    $is_hpos = isset($_GET['page']) && $_GET['page'] === 'wc-orders';

    if ($is_hpos) {
        // Check if there are any orders with age verification status (HPOS only)
        $has_age_verification_data = false;

        $table_name = $wpdb->prefix . 'wc_orders_meta';
        // Check if HPOS table exists
        if ($wpdb->get_var("SHOW TABLES LIKE '$table_name'") === $table_name) {
            $query = $wpdb->prepare("SELECT COUNT(id) FROM {$table_name} WHERE meta_key = %s LIMIT 1", '_wallid_age_verification_status');
            $count = $wpdb->get_var($query);
            $has_age_verification_data = ($count > 0);
        }

        // Only show filter if there's at least one order with age verification data
        if (!$has_age_verification_data) {
            return;
        }

        $selected = isset($_GET['wallid_age_verification_filter']) ? sanitize_text_field($_GET['wallid_age_verification_filter']) : '';
        ?>
        <select name="wallid_age_verification_filter" id="wallid_age_verification_filter">
            <option value=""><?php _e('All Age Statuses', 'wall-id-pay-by-bank'); ?></option>
            <option value="approved" <?php selected($selected, 'approved'); ?>><?php _e('Approved', 'wall-id-pay-by-bank'); ?></option>
            <option value="not_approved" <?php selected($selected, 'not_approved'); ?>><?php _e('Not Approved', 'wall-id-pay-by-bank'); ?></option>
            <option value="not_verified" <?php selected($selected, 'not_verified'); ?>><?php _e('Not Verified', 'wall-id-pay-by-bank'); ?></option>
        </select>
        <?php
    }
}
add_action('woocommerce_order_list_table_restrict_manage_orders', 'wallid_add_age_verification_filter');

// 4. Filter Logic (HPOS)
function wallid_hpos_filter_orders_by_age_verification($query_args) {
    if (isset($_GET['wallid_age_verification_filter']) && $_GET['wallid_age_verification_filter'] !== '') {
        $status = sanitize_text_field($_GET['wallid_age_verification_filter']);

        $query_args['payment_method'] = 'wallid_payment';

        $meta_query = isset($query_args['meta_query']) ? $query_args['meta_query'] : array();

        // Missing age data means no check, not a failed verification.
        $meta_query[] = array(
            'key' => '_wallid_age_verification_status',
            'value' => $status,
            'compare' => '='
        );

        $query_args['meta_query'] = $meta_query;
    }
    return $query_args;
}
add_filter('woocommerce_order_list_table_prepare_items_query_args', 'wallid_hpos_filter_orders_by_age_verification');

// Register custom order status 'payment-sent'
function wallid_register_payment_sent_order_status() {
    register_post_status('wc-payment-sent', array(
        'label'                     => _x('Payment Sent', 'Order status', 'wall-id-pay-by-bank'),
        'public'                    => true,
        'exclude_from_search'       => false,
        'show_in_admin_all_list'    => true,
        'show_in_admin_status_list' => true,
        /* translators: %s: count */
        'label_count'               => _n_noop('Payment Sent <span class="count">(%s)</span>', 'Payment Sent <span class="count">(%s)</span>', 'wall-id-pay-by-bank')
    ));
}
add_action('init', 'wallid_register_payment_sent_order_status');

// Add custom status to WooCommerce order statuses list
function wallid_add_payment_sent_to_order_statuses($order_statuses) {
    $new_order_statuses = array();
    
    // Insert 'payment-sent' right after 'pending'
    foreach ($order_statuses as $key => $status) {
        $new_order_statuses[$key] = $status;
        if ('wc-pending' === $key) {
            $new_order_statuses['wc-payment-sent'] = _x('Payment Sent', 'Order status', 'wall-id-pay-by-bank');
        }
    }
    
    return $new_order_statuses;
}
add_filter('wc_order_statuses', 'wallid_add_payment_sent_to_order_statuses');

// Allow payment_complete() to transition from payment-sent to processing/completed
function wallid_valid_statuses_for_payment_complete($statuses, $order) {
    $statuses[] = 'payment-sent';
    return $statuses;
}
add_filter('woocommerce_valid_order_statuses_for_payment_complete', 'wallid_valid_statuses_for_payment_complete', 10, 2);

add_action('plugins_loaded', 'woocommerce_gateway_wallid_init');
