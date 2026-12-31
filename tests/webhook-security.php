<?php
// Isolated webhook contract. No WordPress installation, network access or live secret.
namespace WallidCommerceGateway {
    function file_get_contents($path) { return $GLOBALS['body']; }
    function wallid_log($message, $level) {
        if (strpos($message, 'fixture-secret') !== false) {
            throw new \RuntimeException('Unexpected credential in log');
        }
    }
}
namespace {
    if (PHP_SAPI !== 'cli') { exit; }
    require_once __DIR__ . '/../src/PaymentNotification.php';
    use WallidCommerceGateway\PaymentNotification;

    function sanitize_text_field($value) { return trim($value); }
    function wp_unslash($value) { return $value; }
    function __($text) { return $text; }
    function wc_get_order($id) { return $GLOBALS['fixture']; }
    class WC_Order {
        public $state = 'pending';
        public $gateway = 'wallid_payment';
        public function get_id() { return 12; }
        public function get_payment_method() { return $this->gateway; }
        public function get_meta($key) { return 'sample-payment'; }
        public function is_paid() { return $this->state === 'paid'; }
        public function add_order_note($note) {}
        public function update_status($status) { $this->state = $status; }
        public function payment_complete($reference = '') { $this->state = 'paid'; }
        public function cancel_order() { $this->state = 'cancelled'; }
    }
    $cases = [
        'paid' => [200, 'paid'],
        'failed' => [200, 'cancelled'],
        'sent' => [200, 'payment-sent'],
        'missing' => [401, 'pending'],
        'invalid' => [401, 'pending'],
        'different' => [400, 'pending'],
        'other_gateway' => [400, 'pending'],
        'already_paid' => [200, 'paid'],
        'malformed' => [400, 'pending'],
    ];
    if (!isset($argv[1])) {
        foreach ($cases as $name => $expected) {
            passthru(escapeshellarg(PHP_BINARY).' '.escapeshellarg(__FILE__).' '.escapeshellarg($name), $code);
            if ($code !== 0) { throw new RuntimeException("Webhook test failed: $name"); }
        }
        echo count($cases)." webhook cases passed\n";
        exit;
    }
    $case = $argv[1];
    $fixture = new WC_Order();
    if ($case === 'other_gateway') { $fixture->gateway = 'cod'; }
    if ($case === 'already_paid') { $fixture->state = 'paid'; }
    $status = in_array($case, ['failed','sent'], true) ? $case : 'paid';
    if ($case === 'already_paid') { $status = 'failed'; }
    if ($case === 'malformed') { $status = []; }
    $body = json_encode(['order_id'=>12, 'status'=>$status, 'paymentId'=>$case === 'different' ? 'other' : 'sample-payment']);
    if ($case !== 'missing') {
        $_SERVER['HTTP_X_WALLID_SIGNATURE'] = $case === 'invalid' ? 'invalid' : hash_hmac('sha256', $body, 'fixture-secret');
    }
    ob_start();
    register_shutdown_function(function () use ($fixture, $cases, $case) {
        $json = json_decode(ob_get_clean(), true);
        if (!is_array($json) || [http_response_code(),$fixture->state] !== $cases[$case]) {
            fwrite(STDERR,"Unexpected result in $case\n");
            exit(1);
        }
    });
    PaymentNotification::process('test', 'fixture-secret');
}
