<?php

namespace WallidCommerceGateway;

class WallidApiClient
{
    private $terminal_id;
    private $terminal_secret;
    private $api_base_url;

    public function __construct($terminal_id, $terminal_secret, $api_base_url = 'https://pay.wallid.co')
    {
        $this->terminal_id     = $terminal_id;
        $this->terminal_secret = $terminal_secret;
        $this->api_base_url    = rtrim($api_base_url, '/');
    }

    /**
     * Create and process a payment
     *
     * @param float $total Payment total amount
     * @param string $orderId Order ID/reference number
     * @param string $currency Currency code (e.g., 'GBP', 'USD')
     * @param string $checkoutUrl Checkout URL
     * @param string $successUrl Success redirect URL
     * @param string $payRedirectUrl Base URL for payment redirect (e.g., 'https://pay.wallid.co')
     * @return array|false Returns array with 'url' and 'paymentId' on success, false on failure
     */
    public function createPayment($total, $orderId, $currency, $checkoutUrl, $successUrl = null, $payRedirectUrl = null)
    {
        // Validate shopId/terminal_id is set
        if (empty($this->terminal_id)) {
            wallid_log('Wallid API Error: shopId (terminal_id) is empty', 'error');
            return false;
        }
        
        $payload = [
            'currency' => $currency,
            'total' => $total,
            'orderId' => $orderId,
            'shopId' => $this->terminal_id, // Using terminal_id as shopId
            'checkoutUrl' => $checkoutUrl,
            'successUrl' => $successUrl ? $successUrl : $checkoutUrl,
            'paymentType' => 'WOOCOMMERCE',
        ];

        // Public endpoint - authentication via shopId in payload
        $response = $this->makeRequest('POST', '/api/payment/public/v1/pay/create', $payload, true, [
            'X-WooCommerce-Plugin-Version' => '1.2.0',
        ]);

        if ($response === false) {
            return false;
        }

        if (is_array($response) && (isset($response['errors']) || isset($response['error']))) {
            wallid_log('Wallid rejected payment creation.');
            return false;
        }
        $paymentId = is_array($response) ? ($response['paymentId'] ?? null) : $response;
        if (!is_string($paymentId) || !preg_match('/^[a-zA-Z0-9_-]+$/D', $paymentId)) {
            wallid_log('Invalid payment identifier returned by Wallid.');
            return false;
        }

        // Build redirect URL with base64 encoded payment data
        $finalUrl = $this->buildPaymentRedirectUrl($payRedirectUrl ?: $this->api_base_url, $paymentId);

        return [
            'url' => $finalUrl,
            'paymentId' => $paymentId
        ];
    }

    /**
     * Build payment redirect URL with base64 encoded payment data
     *
     * @param string $baseUrl Base redirect URL
     * @param string $paymentId Payment ID
     * @return string Final redirect URL with encoded data parameter
     */
    private function buildPaymentRedirectUrl($baseUrl, $paymentId)
    {
        // Parse the base URL
        $parsedUrl = wp_parse_url($baseUrl);
        
        if ($parsedUrl === false) {
            wallid_log('Wallid API Error: Invalid base URL for payment redirect', 'warning');
            return $baseUrl;
        }

        // Create base64 encoded JSON with paymentId
        $paymentData = json_encode(['paymentId' => $paymentId]);
        $base64PaymentData = base64_encode($paymentData);

        // Build the URL with query parameter
        $scheme = isset($parsedUrl['scheme']) ? $parsedUrl['scheme'] : 'https';
        $host = isset($parsedUrl['host']) ? $parsedUrl['host'] : '';
        $path = isset($parsedUrl['path']) ? $parsedUrl['path'] : '';
        $port = isset($parsedUrl['port']) ? ':' . $parsedUrl['port'] : '';

        $url = $scheme . '://' . $host . $port . $path;
        $url .= '?data=' . urlencode($base64PaymentData);

        return $url;
    }

    /**
     * Check payment status by payment ID
     *
     * @param string $paymentId Payment ID
     * @return array|false Returns payment data on success, false on failure
     */
    public function checkStatusByPaymentId($paymentId)
    {
        // Update endpoint based on actual API structure
        // Assuming endpoint format: /api/payment/public/v1/pay/{paymentId}/status
        $response = $this->makeRequest('GET', '/api/payment/public/v1/pay/' . urlencode($paymentId) . '/status', null, true);

        if ($response === false) {
            return false;
        }

        return [
            'data' => $response
        ];
    }

    /**
     * Make HTTP request to the API
     *
     * @param string $method HTTP method (GET, POST, etc.)
     * @param string $endpoint API endpoint
     * @param array|null $data Request payload for POST requests
     * @param bool $isPublic Whether this is a public endpoint (no auth headers needed)
     * @param array $additionalHeaders Additional headers for this request
     * @return array|false Decoded JSON response or false on failure
     */
    private function makeRequest($method, $endpoint, $data = null, $isPublic = false, $additionalHeaders = [])
    {
        $url = $this->api_base_url . $endpoint;

        $headers = array_merge([
            'Content-Type' => 'application/json',
        ], $additionalHeaders);

        // Add authentication headers only for non-public endpoints.
        if (!$isPublic) {
            $headers['X-Terminal-ID'] = $this->terminal_id;
            $headers['X-Terminal-Secret'] = $this->terminal_secret;
        }

        $args = [
            'headers' => $headers,
            'timeout' => 30,
            'sslverify' => true,
            'redirection' => 0,
        ];

        if ($data !== null) {
            $args['body'] = wp_json_encode($data);
        }

        if ($method === 'POST') {
            $response = wp_remote_post($url, $args);
        } elseif ($method === 'GET') {
            $response = wp_remote_get($url, $args);
        } else {
            $args['method'] = $method;
            $response = wp_remote_request($url, $args);
        }

        if (is_wp_error($response)) {
            wallid_log('Wallid API request failed.', 'error');
            return false;
        }

        $httpCode = wp_remote_retrieve_response_code($response);
        $response = wp_remote_retrieve_body($response);

        if ($httpCode < 200 || $httpCode >= 300) {
            wallid_log('Wallid API HTTP error ' . (int) $httpCode);
            return false;
        }

        $decoded = json_decode($response, true);
        if (json_last_error() !== JSON_ERROR_NONE) {
            wallid_log('Wallid API JSON Error: ' . json_last_error_msg(), 'error');
            return false;
        }

        return $decoded;
    }
}

