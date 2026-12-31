<?php
namespace {
define('ABSPATH', '/');
class WP_REST_Response {
    public $data;
    function get_status(){return 200;}
    function get_data(){return $this->data;}
    function set_data($data){$this->data=$data;}
    function header($k,$v){}
}
function wp_parse_url($u,$c){return parse_url($u,$c);}
function wc_get_order_id_by_order_key($key){return $key==='test'?1:0;}
function wc_get_order($id){return $GLOBALS['o'];}
function WC(){return $GLOBALS['gateway'];}
function add_option(...$args){return true;}
function delete_option($name){}
}
namespace WallidCommerceGateway {
require $argv[1].'/src/UcpPaymentLink.php';
function wallid_log(...$args){}
class WallidPaymentGateway {
    public $calls=0;
    public $url;
    function payment_gateways(){return $this;}
    function get_available_payment_gateways(){return ['wallid_payment'=>$this];}
    function process_payment($id){
        $this->calls++;
        if (!$this->url) throw new \Exception();
        $GLOBALS['o']->meta['_wallid_payment_url']=$this->url;
        $GLOBALS['o']->meta['_wallid_payment_id']='payment';
        return ['result'=>'success','redirect'=>$this->url];
    }
}
class Order {
    public $meta=[], $method='', $pending=true, $total='0.50';
    function get_checkout_payment_url(){return 'https://store/order-pay/1/?pay_for_order=true&key=test';}
    function get_payment_method(){return $this->method;}
    function set_payment_method($g){$this->method='wallid_payment';}
    function get_meta($k){return $this->meta[$k]??'';}
    function update_meta_data($k,$v){$this->meta[$k]=$v;}
    function has_status($s){return $this->pending;}
    function needs_payment(){return true;}
    function get_total(){return $this->total;}
    function get_currency(){return 'GBP';}
    function save(){}
}
class Request {
    public $method;
    function get_method(){return $this->method;}
    function get_route(){return '/wc/ucp/v1/checkout-sessions/id'.($this->method==='POST'?'/complete':'');}
}
function check($method,$expected,$calls,$status='requires_escalation'){
    global $gateway,$o;
    $req=new Request;
    $req->method=$method;
    $r=new \WP_REST_Response;
    $r->data=['ucp'=>['status'=>'success'],'status'=>$status,'continue_url'=>$o->get_checkout_payment_url(),'messages'=>[['code'=>'ESCALATION_REQUIRED']]];
    $out=UcpPaymentLink::filter($r,null,$req)->get_data();
    if($out['continue_url']!==$expected || $gateway->calls!==$calls)throw new \Exception('Failed '.$method.' '.$calls);
}
$gateway=new WallidPaymentGateway;
$o=new Order;
$default=$o->get_checkout_payment_url();
$gateway->url=$link='https://'.$argv[2].'?data=YWJj%3D';
check('GET',$default,0);
check('POST',$default,0,'incomplete');
$o->method='cod';
check('POST',$default,0);
$o->method='';
check('POST',$link,1);
check('POST',$link,1);
check('GET',$link,1);
$o->pending=false;
check('GET',$default,1);
$o=new Order;
$gateway->url=null;
check('POST',$default,2);
check('POST',$default,2);
$o=new Order;
$gateway->url='https://example.com/?data=abc';
check('POST',$default,3);
echo "10 checks passed\n";
}
