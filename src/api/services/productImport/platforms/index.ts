import { PlatformReader } from '../types';
import { mercadolivre } from './mercadolivre';
import { nuvemshop } from './nuvemshop';
import { shopify } from './shopify';
import { vtex } from './vtex';
import { woocommerce } from './woocommerce';
import { yupoo } from './yupoo';

export const PLATFORM_READERS: PlatformReader[] = [
  shopify,
  vtex,
  nuvemshop,
  woocommerce,
  mercadolivre,
  yupoo,
];
