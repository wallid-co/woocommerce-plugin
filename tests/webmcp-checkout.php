<?php
// CLI contract tests; run without WordPress or a database.
if (PHP_SAPI !== 'cli') { exit; }
require_once __DIR__ . '/../src/WebMcpCheckout.php';
require_once __DIR__ . '/../src/AdminPortalOptions.php';
use WallidCommerceGateway\WebMcpCheckout;
use WallidCommerceGateway\AdminPortalOptions;
function check($value, $message) { if (!$value) { throw new RuntimeException($message); } }
$settings = [];
$actions = [];
$scripts = [];
$inline = [];
function wp_add_inline_script(...$args) { $GLOBALS['inline'][] = $args; }
$checkout = true;
$endpoint = false;
function get_option($name, $default) { return $GLOBALS['settings']; }
function add_action($name, $callback) { $GLOBALS['actions'][$name] = $callback; }
function is_checkout() { return $GLOBALS['checkout']; }
function is_wc_endpoint_url() { return $GLOBALS['endpoint']; }
function plugins_url($path, $file) { return $path; }
function wp_enqueue_script(...$args) { $GLOBALS['scripts'][] = $args; }
function WC() { return $GLOBALS['wc']; }
function wc_get_price_decimals() { return 2; }
function wc_format_decimal($total, $places) { return number_format($total, $places, '.', ''); }
function get_woocommerce_currency() { return 'GBP'; }
function esc_attr($value) { return htmlspecialchars($value, ENT_QUOTES); }
function esc_html($value) { return htmlspecialchars($value, ENT_QUOTES); }
function wp_enqueue_style(...$args) { $GLOBALS['styles'][] = $args; }

check(AdminPortalOptions::get()['webmcp_preview']['default'] === 'no', 'setting must default off');
WebMcpCheckout::init(); check(!$actions, 'no hooks when disabled');
$settings['webmcp_preview'] = 'yes'; WebMcpCheckout::init();
check(isset($actions['wp_enqueue_scripts'], $actions['woocommerce_review_order_after_submit']), 'missing checkout hooks');
$checkout = false; WebMcpCheckout::enqueue(); $checkout = true; $endpoint = true; WebMcpCheckout::enqueue();
check(!$scripts, 'no scripts on other pages or order endpoints');
$endpoint = false; WebMcpCheckout::enqueue(); check(count($scripts) === 1 && $scripts[0][1] === 'assets/js/wallid-webmcp.js', 'script on checkout');
$wc = (object) ['cart' => new class { public function get_total($context) { check($context === 'edit', 'raw total'); return '0.6'; } }];
ob_start(); WebMcpCheckout::classic_snapshot(); $marker = ob_get_clean();
check($marker === '<span hidden data-wallid-quote data-total="0.60" data-currency="GBP"></span>', 'only total and currency in classic fragment');
check(AdminPortalOptions::get()['webmcp_orders']['default'] === 'no' && !$inline, 'read-only stores must stay read-only');
$settings['webmcp_orders'] = 'yes';
WebMcpCheckout::enqueue();
check($inline === [['wallid-webmcp-checkout', 'window.wallidWebMcpOrders = true;', 'before']], 'order tool must be opt-in');
check(AdminPortalOptions::get()['webmcp_diagnostics']['default'] === 'no' && !isset($actions['wp_footer']), 'diagnostics must be opt-in');
$settings['webmcp_diagnostics'] = 'yes';
$endpoint = true; WebMcpCheckout::enqueue();
check(!isset($actions['wp_footer']), 'no panel on order endpoint');
$endpoint = false; WebMcpCheckout::enqueue();
ob_start(); call_user_func($actions['wp_footer']); $panel = ob_get_clean();
check(strpos($panel, 'wallid-diagnostics') !== false && strpos($panel, 'wallid_place_order') !== false, 'diagnostic markup');
check($styles[0][1] === 'assets/css/webmcp-diagnostics.css', 'diagnostic styles');
echo "PHP: preview gates, diagnostics, orders and classic quote OK\n";
