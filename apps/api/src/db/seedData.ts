import {
  CarrierSegment,
  IntegrationMode,
  KycStatus,
  MarkupType,
  PrismaClient,
  UserRole,
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import { encrypt } from '../utils/crypto';

export interface CarrierPreset {
  code: string;
  name: string;
  segment: CarrierSegment;
  integrationMode: IntegrationMode;
  volumetricDivisor: number;
  minWeightKg: string;
  weightSlabKg: string;
  markupType: MarkupType;
  retailMarkup: string;
  vendorMarkup: string;
  hubHandlingFee: string;
  codFeePct: string;
  codFeeMin: string;
  carrierRemitDays: number;
  vendorPayoutDays: number;
  rtoChargePct: string;
  liabilityCapInr: string;
  claimWindowDays: number;
  disputeWindowHrs: number;
  supportsFragile: boolean;
  supportsCriticalCargo: boolean;
  supportsOtpPod: boolean;
  supportsSignaturePhotoPod: boolean;
  supportsMultiPiece: boolean;
  supportsOda: boolean;
  supportsOversize: boolean;
  maxWeightKg: string | null;
  fuelSurchargePct: string;
  docketFeeInr: string;
  odaSurchargeInr: string;
  oversizeThresholdCm: number;
  oversizeFeeInr: string;
  fragileHandlingFeeInr: string;
  criticalSecurityFeeInr: string;
  otpPodFeeInr: string;
  insuranceAvailable: boolean;
  insuranceRatePct: string;
  insuranceMinFeeInr: string;
  maxInsuredValueInr: string;
}

interface CarrierCapabilityBaseline {
  supportsFragile: boolean;
  supportsCriticalCargo: boolean;
  supportsOtpPod: boolean;
  supportsSignaturePhotoPod: boolean;
  supportsMultiPiece: boolean;
  supportsOda: boolean;
  supportsOversize: boolean;
  maxWeightKg: string | null;
  fuelSurchargePct: string;
  docketFeeInr: string;
  odaSurchargeInr: string;
  oversizeThresholdCm: number;
  oversizeFeeInr: string;
  fragileHandlingFeeInr: string;
  criticalSecurityFeeInr: string;
  otpPodFeeInr: string;
  insuranceAvailable: boolean;
  insuranceRatePct: string;
  insuranceMinFeeInr: string;
  maxInsuredValueInr: string;
}

const CAPABILITY_BASELINES: Record<string, CarrierCapabilityBaseline> = {
  BLUEDART: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: true,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '50.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '150.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '200.00',
    fragileHandlingFeeInr: '50.00',
    criticalSecurityFeeInr: '150.00',
    otpPodFeeInr: '15.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '50.00',
    maxInsuredValueInr: '200000.00',
  },
  DELHIVERY: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: true,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '50.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '140.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '180.00',
    fragileHandlingFeeInr: '45.00',
    criticalSecurityFeeInr: '140.00',
    otpPodFeeInr: '15.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '50.00',
    maxInsuredValueInr: '100000.00',
  },
  DTDC: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: true,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '50.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '150.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '180.00',
    fragileHandlingFeeInr: '50.00',
    criticalSecurityFeeInr: '150.00',
    otpPodFeeInr: '15.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '50.00',
    maxInsuredValueInr: '100000.00',
  },
  FEDEX: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '70.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '200.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '250.00',
    fragileHandlingFeeInr: '75.00',
    criticalSecurityFeeInr: '250.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.25',
    insuranceMinFeeInr: '75.00',
    maxInsuredValueInr: '500000.00',
  },
  ECOM_EXPRESS: {
    supportsFragile: true,
    supportsCriticalCargo: false,
    supportsOtpPod: true,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: false,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '30.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '125.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '175.00',
    fragileHandlingFeeInr: '40.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '12.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '50.00',
    maxInsuredValueInr: '50000.00',
  },
  XPRESSBEES: {
    supportsFragile: true,
    supportsCriticalCargo: false,
    supportsOtpPod: true,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: false,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '30.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '125.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '175.00',
    fragileHandlingFeeInr: '40.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '12.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '50.00',
    maxInsuredValueInr: '50000.00',
  },
  SHADOWFAX: {
    supportsFragile: true,
    supportsCriticalCargo: false,
    supportsOtpPod: true,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: false,
    supportsOda: false,
    supportsOversize: true,
    maxWeightKg: '20.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '0.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '150.00',
    fragileHandlingFeeInr: '40.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '10.00',
    insuranceAvailable: false,
    insuranceRatePct: '0.00',
    insuranceMinFeeInr: '0.00',
    maxInsuredValueInr: '0.00',
  },
  TRACKON: {
    supportsFragile: true,
    supportsCriticalCargo: false,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: false,
    supportsMultiPiece: false,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '30.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '140.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '180.00',
    fragileHandlingFeeInr: '45.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: false,
    insuranceRatePct: '0.00',
    insuranceMinFeeInr: '0.00',
    maxInsuredValueInr: '0.00',
  },
  PROFESSIONAL: {
    supportsFragile: false,
    supportsCriticalCargo: false,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: false,
    supportsMultiPiece: false,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '25.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '120.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '150.00',
    fragileHandlingFeeInr: '0.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: false,
    insuranceRatePct: '0.00',
    insuranceMinFeeInr: '0.00',
    maxInsuredValueInr: '0.00',
  },
  GATI: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '2000.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '250.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '350.00',
    fragileHandlingFeeInr: '75.00',
    criticalSecurityFeeInr: '250.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.25',
    insuranceMinFeeInr: '100.00',
    maxInsuredValueInr: '500000.00',
  },
  SAFEXPRESS: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '2000.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '250.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '350.00',
    fragileHandlingFeeInr: '75.00',
    criticalSecurityFeeInr: '250.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.25',
    insuranceMinFeeInr: '100.00',
    maxInsuredValueInr: '500000.00',
  },
  TCI_XPS: {
    supportsFragile: true,
    supportsCriticalCargo: true,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '1500.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '250.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '300.00',
    fragileHandlingFeeInr: '75.00',
    criticalSecurityFeeInr: '200.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '75.00',
    maxInsuredValueInr: '300000.00',
  },
  RIVIGO: {
    supportsFragile: true,
    supportsCriticalCargo: false,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: true,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '1500.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '250.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '300.00',
    fragileHandlingFeeInr: '75.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: true,
    insuranceRatePct: '1.00',
    insuranceMinFeeInr: '75.00',
    maxInsuredValueInr: '200000.00',
  },
  VRL: {
    supportsFragile: true,
    supportsCriticalCargo: false,
    supportsOtpPod: false,
    supportsSignaturePhotoPod: false,
    supportsMultiPiece: true,
    supportsOda: true,
    supportsOversize: true,
    maxWeightKg: '2000.00',
    fuelSurchargePct: '0.00',
    docketFeeInr: '0.00',
    odaSurchargeInr: '250.00',
    oversizeThresholdCm: 120,
    oversizeFeeInr: '300.00',
    fragileHandlingFeeInr: '75.00',
    criticalSecurityFeeInr: '0.00',
    otpPodFeeInr: '0.00',
    insuranceAvailable: false,
    insuranceRatePct: '0.00',
    insuranceMinFeeInr: '0.00',
    maxInsuredValueInr: '0.00',
  },
};

type CoreCarrierPreset = Omit<CarrierPreset, keyof CarrierCapabilityBaseline>;

/** 14 verified carriers with industry default presets per SRS Section 4 */
const CORE_CARRIER_PRESETS: readonly CoreCarrierPreset[] = [
  {
    code: 'DTDC',
    name: 'DTDC',
    segment: 'PARCEL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '2.00',
    codFeeMin: '30.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '1500.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'BLUEDART',
    name: 'Blue Dart',
    segment: 'PARCEL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '2.00',
    codFeeMin: '35.00',
    carrierRemitDays: 4,
    vendorPayoutDays: 6,
    rtoChargePct: '100.00',
    liabilityCapInr: '3000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'DELHIVERY',
    name: 'Delhivery',
    segment: 'PARCEL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '1.80',
    codFeeMin: '30.00',
    carrierRemitDays: 3,
    vendorPayoutDays: 5,
    rtoChargePct: '90.00',
    liabilityCapInr: '3000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'FEDEX',
    name: 'FedEx',
    segment: 'INTL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '18.00',
    vendorMarkup: '12.00',
    hubHandlingFee: '25.00',
    codFeePct: '2.50',
    codFeeMin: '50.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '5000.00',
    claimWindowDays: 10,
    disputeWindowHrs: 48,
  },
  {
    code: 'TRACKON',
    name: 'Trackon',
    segment: 'PARCEL',
    integrationMode: 'HYBRID',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '2.00',
    codFeeMin: '30.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '1000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'SHADOWFAX',
    name: 'Shadowfax',
    segment: 'PARCEL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '1.80',
    codFeeMin: '30.00',
    carrierRemitDays: 3,
    vendorPayoutDays: 5,
    rtoChargePct: '100.00',
    liabilityCapInr: '2000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'XPRESSBEES',
    name: 'Xpressbees',
    segment: 'PARCEL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '2.00',
    codFeeMin: '30.00',
    carrierRemitDays: 4,
    vendorPayoutDays: 6,
    rtoChargePct: '100.00',
    liabilityCapInr: '3000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'ECOM_EXPRESS',
    name: 'Ecom Express',
    segment: 'PARCEL',
    integrationMode: 'API',
    volumetricDivisor: 5000,
    minWeightKg: '0.500',
    weightSlabKg: '0.500',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '2.00',
    codFeeMin: '30.00',
    carrierRemitDays: 4,
    vendorPayoutDays: 6,
    rtoChargePct: '100.00',
    liabilityCapInr: '3000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'GATI',
    name: 'Gati (Allcargo)',
    segment: 'B2B',
    integrationMode: 'HYBRID',
    volumetricDivisor: 4500,
    minWeightKg: '5.000',
    weightSlabKg: '1.000',
    markupType: 'PCT',
    retailMarkup: '12.00',
    vendorMarkup: '8.00',
    hubHandlingFee: '35.00',
    codFeePct: '2.00',
    codFeeMin: '50.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '2000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'SAFEXPRESS',
    name: 'Safexpress',
    segment: 'B2B',
    integrationMode: 'HYBRID',
    volumetricDivisor: 4500,
    minWeightKg: '10.000',
    weightSlabKg: '1.000',
    markupType: 'PCT',
    retailMarkup: '12.00',
    vendorMarkup: '8.00',
    hubHandlingFee: '40.00',
    codFeePct: '2.00',
    codFeeMin: '50.00',
    carrierRemitDays: 10,
    vendorPayoutDays: 12,
    rtoChargePct: '100.00',
    liabilityCapInr: '2500.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'PROFESSIONAL',
    name: 'Professional Couriers',
    segment: 'PARCEL',
    integrationMode: 'HYBRID',
    volumetricDivisor: 5000,
    minWeightKg: '0.250',
    weightSlabKg: '0.250',
    markupType: 'PCT',
    retailMarkup: '15.00',
    vendorMarkup: '10.00',
    hubHandlingFee: '15.00',
    codFeePct: '2.00',
    codFeeMin: '30.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '1000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'VRL',
    name: 'VRL Logistics',
    segment: 'B2B',
    integrationMode: 'HYBRID',
    volumetricDivisor: 4500,
    minWeightKg: '10.000',
    weightSlabKg: '5.000',
    markupType: 'PCT',
    retailMarkup: '12.00',
    vendorMarkup: '8.00',
    hubHandlingFee: '40.00',
    codFeePct: '2.00',
    codFeeMin: '50.00',
    carrierRemitDays: 10,
    vendorPayoutDays: 12,
    rtoChargePct: '100.00',
    liabilityCapInr: '2000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'TCI_XPS',
    name: 'TCI XPS',
    segment: 'B2B',
    integrationMode: 'HYBRID',
    volumetricDivisor: 4500,
    minWeightKg: '5.000',
    weightSlabKg: '1.000',
    markupType: 'PCT',
    retailMarkup: '12.00',
    vendorMarkup: '8.00',
    hubHandlingFee: '35.00',
    codFeePct: '2.00',
    codFeeMin: '50.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '2000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
  {
    code: 'RIVIGO',
    name: 'Rivigo (Mahindra)',
    segment: 'B2B',
    integrationMode: 'API',
    volumetricDivisor: 4500,
    minWeightKg: '10.000',
    weightSlabKg: '1.000',
    markupType: 'PCT',
    retailMarkup: '12.00',
    vendorMarkup: '8.00',
    hubHandlingFee: '40.00',
    codFeePct: '2.00',
    codFeeMin: '50.00',
    carrierRemitDays: 7,
    vendorPayoutDays: 9,
    rtoChargePct: '100.00',
    liabilityCapInr: '3000.00',
    claimWindowDays: 7,
    disputeWindowHrs: 48,
  },
];

export const CARRIER_PRESETS: readonly CarrierPreset[] = CORE_CARRIER_PRESETS.map((preset) => ({
  ...preset,
  ...CAPABILITY_BASELINES[preset.code],
}));

export interface DevAccountSeed {
  role: UserRole;
  name: string;
  email: string;
  phone: string;
  password: string;
  kycStatus: KycStatus;
}

export const DEV_ACCOUNTS: readonly DevAccountSeed[] = [
  {
    role: 'SUPER_ADMIN',
    name: 'Super Admin',
    email: 'admin@mca-kota.in',
    phone: '9000000001',
    password: 'Admin@123',
    kycStatus: 'APPROVED',
  },
  {
    role: 'HUB_OPERATOR',
    name: 'Kota Hub Operator',
    email: 'staff@mca-kota.in',
    phone: '9000000002',
    password: 'Staff@123',
    kycStatus: 'APPROVED',
  },
  {
    role: 'RETAIL_CUSTOMER',
    name: 'Demo Retail Customer',
    email: 'customer@mca-kota.in',
    phone: '9000000003',
    password: 'Customer@123',
    kycStatus: 'APPROVED',
  },
  {
    role: 'VENDOR',
    name: 'Kota Traders Vendor',
    email: 'vendor@mca-kota.in',
    phone: '9000000004',
    password: 'Vendor@123',
    kycStatus: 'APPROVED',
  },
];

export const SAMPLE_VENDOR_BANK_ACCOUNT = '12345678901234';

export const WALKIN_COUNTER_ACCOUNT = {
  email: 'walkin@mca-kota.in',
  role: 'RETAIL_CUSTOMER' as UserRole,
  name: 'Kota Hub Walk-In Counter',
  phone: '9000000099',
  kycStatus: 'APPROVED' as KycStatus,
};

/**
 * Idempotently seed all 14 carriers, default presets, dev accounts, wallets, and sample vendor profile.
 * Preserves any carrier whose `isPresetDefault` is already `false`.
 */
export async function seedDatabase(prisma: PrismaClient, encryptionKey: string): Promise<void> {
  // 1. Seed 14 carriers & configs
  for (const preset of CARRIER_PRESETS) {
    const existing = await prisma.carrier.findUnique({ where: { code: preset.code } });
    // Never overwrite custom admin terms
    if (existing && !existing.isPresetDefault) {
      continue;
    }

    const configData = {
      volumetricDivisor: preset.volumetricDivisor,
      minWeightKg: preset.minWeightKg,
      weightSlabKg: preset.weightSlabKg,
      markupType: preset.markupType,
      retailMarkup: preset.retailMarkup,
      vendorMarkup: preset.vendorMarkup,
      hubHandlingFee: preset.hubHandlingFee,
      codFeePct: preset.codFeePct,
      codFeeMin: preset.codFeeMin,
      carrierRemitDays: preset.carrierRemitDays,
      vendorPayoutDays: preset.vendorPayoutDays,
      rtoChargePct: preset.rtoChargePct,
      liabilityCapInr: preset.liabilityCapInr,
      claimWindowDays: preset.claimWindowDays,
      disputeWindowHrs: preset.disputeWindowHrs,
      supportsFragile: preset.supportsFragile,
      supportsCriticalCargo: preset.supportsCriticalCargo,
      supportsOtpPod: preset.supportsOtpPod,
      supportsSignaturePhotoPod: preset.supportsSignaturePhotoPod,
      supportsMultiPiece: preset.supportsMultiPiece,
      supportsOda: preset.supportsOda,
      supportsOversize: preset.supportsOversize,
      maxWeightKg: preset.maxWeightKg,
      fuelSurchargePct: preset.fuelSurchargePct,
      docketFeeInr: preset.docketFeeInr,
      odaSurchargeInr: preset.odaSurchargeInr,
      oversizeThresholdCm: preset.oversizeThresholdCm,
      oversizeFeeInr: preset.oversizeFeeInr,
      fragileHandlingFeeInr: preset.fragileHandlingFeeInr,
      criticalSecurityFeeInr: preset.criticalSecurityFeeInr,
      otpPodFeeInr: preset.otpPodFeeInr,
      insuranceAvailable: preset.insuranceAvailable,
      insuranceRatePct: preset.insuranceRatePct,
      insuranceMinFeeInr: preset.insuranceMinFeeInr,
      maxInsuredValueInr: preset.maxInsuredValueInr,
    };

    const carrier = await prisma.carrier.upsert({
      where: { code: preset.code },
      create: {
        code: preset.code,
        name: preset.name,
        segment: preset.segment,
        integrationMode: preset.integrationMode,
        isActive: true,
        isPresetDefault: true,
      },
      update: {
        name: preset.name,
        segment: preset.segment,
        integrationMode: preset.integrationMode,
        isPresetDefault: true,
      },
    });

    await prisma.carrierConfig.upsert({
      where: { carrierId: carrier.id },
      create: { carrierId: carrier.id, ...configData },
      update: configData,
    });
  }

  // 2. Seed 4 dev accounts (non-destructive on re-runs)
  const usersByEmail = new Map<string, string>();
  for (const acct of DEV_ACCOUNTS) {
    const passwordHash = await bcrypt.hash(acct.password, 10);
    const user = await prisma.user.upsert({
      where: { email: acct.email },
      create: {
        role: acct.role,
        name: acct.name,
        email: acct.email,
        phone: acct.phone,
        passwordHash,
        kycStatus: acct.kycStatus,
        isActive: true,
      },
      update: {},
    });
    usersByEmail.set(acct.email, user.id);
  }

  // 3. Initialize wallets for Retail Customer & Sample Vendor (never clobber existing balances)
  const customerId = usersByEmail.get('customer@mca-kota.in')!;
  await prisma.wallet.upsert({
    where: { userId: customerId },
    create: {
      userId: customerId,
      balanceInr: '1000.00',
      holdAmountInr: '0.00',
      creditLimitInr: '0.00',
    },
    update: {},
  });

  const vendorId = usersByEmail.get('vendor@mca-kota.in')!;
  await prisma.wallet.upsert({
    where: { userId: vendorId },
    create: {
      userId: vendorId,
      balanceInr: '10000.00',
      holdAmountInr: '0.00',
      creditLimitInr: '5000.00',
    },
    update: {},
  });

  // 4. Create APPROVED VendorProfile with encrypted bank account
  const adminId = usersByEmail.get('admin@mca-kota.in')!;
  await prisma.vendorProfile.upsert({
    where: { userId: vendorId },
    create: {
      userId: vendorId,
      businessName: 'Kota Traders Pvt Ltd',
      gstin: '08AABCU9603R1ZM',
      pan: 'AABCU9603R',
      bankAccountEnc: encrypt(SAMPLE_VENDOR_BANK_ACCOUNT, encryptionKey),
      ifsc: 'HDFC0001234',
      pickupAddressJson: {
        line1: 'Shop 12, Vigyan Nagar',
        city: 'Kota',
        state: 'Rajasthan',
        stateCode: '08',
        pincode: '324005',
      },
      verifiedBy: adminId,
    },
    update: {},
  });

  // 5. Seed dedicated system Retail walk-in counter account (₹0.00 wallet)
  const walkinHash = await bcrypt.hash(`WALKIN-${encryptionKey.slice(0, 16)}`, 10);
  const walkinUser = await prisma.user.upsert({
    where: { email: WALKIN_COUNTER_ACCOUNT.email },
    create: {
      role: WALKIN_COUNTER_ACCOUNT.role,
      name: WALKIN_COUNTER_ACCOUNT.name,
      email: WALKIN_COUNTER_ACCOUNT.email,
      phone: WALKIN_COUNTER_ACCOUNT.phone,
      passwordHash: walkinHash,
      kycStatus: WALKIN_COUNTER_ACCOUNT.kycStatus,
      isActive: true,
    },
    update: {},
  });
  await prisma.wallet.upsert({
    where: { userId: walkinUser.id },
    create: {
      userId: walkinUser.id,
      balanceInr: '0.00',
      holdAmountInr: '0.00',
      creditLimitInr: '0.00',
    },
    update: {},
  });
}
