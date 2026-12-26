/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Deterministic Synthetic Dataset Generator for Siddaganga Institute of Technology (SIT), Tumakuru.
 *
 * IMPORTANT DATA SAFETY & HONESTY RULES:
 * - Every person, email, phone number, notice, complaint, and hostel/block/floor/room record
 *   generated here is 100% SYNTHETIC DEMO data tagged with `isSyntheticDemo: true`.
 * - Official SIT institution metadata and the 13 official SIT undergraduate department codes
 *   are used ONLY for structural realism.
 * - Hostel names, capacities, room numbers, and allocations are explicitly labeled DEMO / SYNTHETIC
 *   and do NOT represent actual SIT hostel buildings, capacities, or students.
 * - Negative / malformed test fixtures are exported strictly via `generateNegativeTestFixtures()`
 *   and are NEVER mixed into valid seed collections.
 */

import { createHash } from 'node:crypto';

export const SIT_DEMO_NAMESPACE = 'demo_sit_v1' as const;
export const SIT_DEMO_TENANT_ID = 'tenant_sit_demo_v1' as const;
export const SIT_SEED_VERSION = 'sit_synthetic_300_v1' as const;
export const SIT_EXPECTED_STUDENT_COUNT = 300 as const;

export interface SitDepartmentDef {
  code:
    | 'CS'
    | 'CI'
    | 'AD'
    | 'IS'
    | 'EC'
    | 'EE'
    | 'EI'
    | 'ET'
    | 'CV'
    | 'ME'
    | 'CH'
    | 'BT'
    | 'IM';
  name: string;
  targetStudents: number;
}

export const SIT_OFFICIAL_DEPARTMENTS: readonly SitDepartmentDef[] = [
  { code: 'CS', name: 'Computer Science and Engineering', targetStudents: 36 },
  { code: 'CI', name: 'Computer Science and Engineering (AI & ML)', targetStudents: 24 },
  { code: 'AD', name: 'Artificial Intelligence and Data Science', targetStudents: 24 },
  { code: 'IS', name: 'Information Science and Engineering', targetStudents: 30 },
  { code: 'EC', name: 'Electronics and Communication Engineering', targetStudents: 30 },
  { code: 'EE', name: 'Electrical and Electronics Engineering', targetStudents: 20 },
  { code: 'EI', name: 'Electronics and Instrumentation Engineering', targetStudents: 16 },
  { code: 'ET', name: 'Electronics and Telecommunication Engineering', targetStudents: 16 },
  { code: 'CV', name: 'Civil Engineering', targetStudents: 24 },
  { code: 'ME', name: 'Mechanical Engineering', targetStudents: 28 },
  { code: 'CH', name: 'Chemical Engineering', targetStudents: 18 },
  { code: 'BT', name: 'Biotechnology', targetStudents: 16 },
  { code: 'IM', name: 'Industrial Engineering and Management', targetStudents: 18 },
] as const;

const TOTAL_TARGET_CHECK = SIT_OFFICIAL_DEPARTMENTS.reduce((sum, d) => sum + d.targetStudents, 0);
if (TOTAL_TARGET_CHECK !== SIT_EXPECTED_STUDENT_COUNT) {
  throw new Error(
    `SIT_OFFICIAL_DEPARTMENTS target sum (${TOTAL_TARGET_CHECK}) must equal ${SIT_EXPECTED_STUDENT_COUNT}.`
  );
}

export interface SitInstitutionMetadata {
  id: string;
  namespace: string;
  tenantId: string;
  slug: string;
  lifecycleState: 'ACTIVE';
  institutionName: string;
  systemDisplayName: string;
  institutionLogoText: string;
  accentColorHex: string;
  loginPageSubtitle: string;
  portalPath: string;
  loginPath: string;
  shortName: string;
  location: string;
  campusAddress: string;
  institutionCode: string;
  seedVersion: string;
  isSyntheticDemo: true;
  dataDisclaimer: string;
  createdAt: string;
}

export interface SitSyntheticStudent {
  id: string;
  namespace: string;
  tenantId: string;
  usn: string;
  fullName: string;
  departmentCode: SitDepartmentDef['code'];
  departmentName: string;
  academicYear: 1 | 2 | 3 | 4;
  semester: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  section: 'A' | 'B' | 'C';
  email: string;
  phone: string;
  status: 'ALLOCATED' | 'ACTIVE_WAITLIST' | 'PENDING_VERIFICATION' | 'WITHDRAWN' | 'SUSPENDED';
  hostelId: string | null;
  roomId: string | null;
  seatId: string | null;
  isSyntheticDemo: true;
  createdAt: string;
  updatedAt: string;
}

export interface SitSyntheticHostel {
  id: string;
  namespace: string;
  tenantId: string;
  code: string;
  name: string;
  labelBadge: 'DEMO / SYNTHETIC';
  totalBlocks: number;
  totalFloors: number;
  declaredDemoCapacity: number;
  isSyntheticDemo: true;
  disclaimer: string;
}

export interface SitSyntheticBlock {
  id: string;
  namespace: string;
  tenantId: string;
  hostelId: string;
  code: string;
  name: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticFloor {
  id: string;
  namespace: string;
  tenantId: string;
  hostelId: string;
  blockId: string;
  floorNumber: number;
  label: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticRoom {
  id: string;
  namespace: string;
  tenantId: string;
  hostelId: string;
  blockId: string;
  floorId: string;
  roomNumber: string;
  capacity: 1 | 2 | 3 | 4;
  occupiedCount: number;
  status: 'AVAILABLE' | 'PARTIALLY_OCCUPIED' | 'OCCUPIED' | 'MAINTENANCE';
  isSyntheticDemo: true;
}

export interface SitSyntheticSeat {
  id: string;
  namespace: string;
  tenantId: string;
  hostelId: string;
  roomId: string;
  seatCode: string;
  status: 'AVAILABLE' | 'OCCUPIED' | 'MAINTENANCE';
  occupantStudentId: string | null;
  occupantUsn: string | null;
  isSyntheticDemo: true;
}

export interface SitSyntheticStaff {
  id: string;
  namespace: string;
  tenantId: string;
  staffCode: string;
  fullName: string;
  role: 'CHIEF_WARDEN' | 'WARDEN' | 'DEPUTY_WARDEN' | 'HOSTEL_OFFICE' | 'MAINTENANCE_SUPERVISOR';
  assignedHostelId: string | null;
  email: string;
  phone: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticAllocation {
  id: string;
  namespace: string;
  tenantId: string;
  cycleId: string;
  studentId: string;
  usn: string;
  hostelId: string;
  roomId: string;
  seatId: string;
  status: 'CONFIRMED';
  allocatedAt: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticNotice {
  id: string;
  namespace: string;
  tenantId: string;
  scope: 'PUBLIC' | 'HOSTEL';
  hostelId: string | null;
  title: string;
  body: string;
  status: 'DRAFT' | 'PUBLISHED' | 'EXPIRED';
  pinned: boolean;
  publishedByStaffId: string;
  createdAt: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticMaintenanceRequest {
  id: string;
  namespace: string;
  tenantId: string;
  studentId: string;
  hostelId: string;
  roomId: string;
  category: 'ELECTRICAL' | 'PLUMBING' | 'CARPENTRY' | 'NETWORK' | 'CLEANING';
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  title: string;
  description: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | 'REJECTED';
  assignedStaffId: string | null;
  createdAt: string;
  updatedAt: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticComplaint {
  id: string;
  namespace: string;
  tenantId: string;
  studentId: string;
  category: 'MAINTENANCE' | 'MESS_DEMO' | 'NOISE' | 'SECURITY' | 'ADMINISTRATIVE';
  title: string;
  description: string;
  status: 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED';
  createdAt: string;
  updatedAt: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticStudentRequest {
  id: string;
  namespace: string;
  tenantId: string;
  studentId: string;
  requestType: 'ROOM_CHANGE' | 'LEAVE_PASS' | 'BONAFIDE_LETTER' | 'HOSTEL_EXCEPTION';
  summary: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewedByStaffId: string | null;
  createdAt: string;
  updatedAt: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticNotification {
  id: string;
  namespace: string;
  tenantId: string;
  recipientStudentId: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticActivityEvent {
  id: string;
  namespace: string;
  tenantId: string;
  actorId: string;
  action: string;
  targetType: 'STUDENT' | 'SEAT' | 'NOTICE' | 'MAINTENANCE' | 'COMPLAINT' | 'REQUEST';
  targetId: string;
  timestamp: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticAuditRecord {
  seq: number;
  id: string;
  namespace: string;
  tenantId: string;
  actorId: string;
  eventType: string;
  entityId: string;
  previousHash: string;
  eventHash: string;
  timestamp: string;
  isSyntheticDemo: true;
}

export interface SitSyntheticDataset {
  institution: SitInstitutionMetadata;
  departments: SitDepartmentDef[];
  hostels: SitSyntheticHostel[];
  blocks: SitSyntheticBlock[];
  floors: SitSyntheticFloor[];
  rooms: SitSyntheticRoom[];
  seats: SitSyntheticSeat[];
  staff: SitSyntheticStaff[];
  students: SitSyntheticStudent[];
  allocations: SitSyntheticAllocation[];
  notices: SitSyntheticNotice[];
  maintenanceRequests: SitSyntheticMaintenanceRequest[];
  complaints: SitSyntheticComplaint[];
  studentRequests: SitSyntheticStudentRequest[];
  notifications: SitSyntheticNotification[];
  activityHistory: SitSyntheticActivityEvent[];
  auditRecords: SitSyntheticAuditRecord[];
  dashboardStats: {
    totalStudents: number;
    departmentsCovered: number;
    totalHostels: number;
    totalRooms: number;
    totalSeats: number;
    occupiedSeats: number;
    availableSeats: number;
    maintenanceSeats: number;
    openComplaints: number;
    pendingStudentRequests: number;
  };
  checksumSha256: string;
}

const FIRST_NAMES = [
  'Aarav', 'Aditi', 'Akhil', 'Ananya', 'Arjun', 'Bhavana', 'Chetan', 'Darshan',
  'Deepika', 'Devika', 'Gaurav', 'Harsha', 'Ishaan', 'Kavya', 'Kiran', 'Lakshmi',
  'Mahesh', 'Meghana', 'Nikhil', 'Nisha', 'Pavan', 'Pooja', 'Pranav', 'Priya',
  'Raghav', 'Rakshita', 'Rohan', 'Sahana', 'Sanjay', 'Shreya', 'Siddharth', 'Sneha',
  'Sujay', 'Tanvi', 'Varun', 'Vidya', 'Vinay', 'Yashas', 'Aishwarya', 'Nandini',
] as const;

const LAST_NAMES = [
  'Bhat', 'Deshpande', 'Gowda', 'Hegde', 'Joshi', 'Kulkarni', 'Murthy', 'Naik',
  'Patil', 'Rao', 'Reddy', 'Shetty', 'Shinde', 'Kamath', 'Prasad', 'Verma',
  'Pai', 'Iyengar', 'Menon', 'Acharya', 'Bansal', 'Chakraborty', 'Kapoor', 'Malhotra',
] as const;

const BASE_TIME_MS = Date.parse('2026-08-01T09:00:00.000Z');
const SYNTHETIC_USN_REGEX = /^1SI23(CS|CI|AD|IS|EC|EE|EI|ET|CV|ME|CH|BT|IM)\d{3}$/;
const SYNTHETIC_EMAIL_REGEX = /^[a-z0-9._-]+@synthetic\.sit-demo\.dormex\.local$/;
const SYNTHETIC_PHONE_REGEX = /^\+91-00000-\d{5}$/;

function isoAt(offsetMinutes: number): string {
  return new Date(BASE_TIME_MS + offsetMinutes * 60_000).toISOString();
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function generateSitSyntheticDataset(
  namespace: string = SIT_DEMO_NAMESPACE
): SitSyntheticDataset {
  const tenantId = SIT_DEMO_TENANT_ID;
  const institution: SitInstitutionMetadata = {
    id: `inst_${namespace}`,
    namespace,
    tenantId,
    slug: 'demo-clg',
    lifecycleState: 'ACTIVE',
    institutionName: 'Siddaganga Institute of Technology',
    systemDisplayName: 'SIT Demo Hostel Portal',
    institutionLogoText: 'SIT',
    accentColorHex: '#0F4C81',
    loginPageSubtitle: 'Synthetic Demo Portal (/i/demo-clg) — Official 13 SIT Department Format',
    portalPath: '/i/demo-clg',
    loginPath: '/i/demo-clg/login',
    shortName: 'SIT',
    location: 'Tumakuru, Karnataka, India',
    campusAddress: 'SIT campus, Tumakuru – 572103',
    institutionCode: '1SI',
    seedVersion: SIT_SEED_VERSION,
    isSyntheticDemo: true,
    dataDisclaimer:
      'All students, staff, hostels, rooms, notices, complaints, and allocations in this dataset are strictly synthetic demo records for QA and verification.',
    createdAt: isoAt(0),
  };

  // Synthetic Demo Hostels (explicitly NOT official SIT building names or capacities)
  const hostels: SitSyntheticHostel[] = [
    {
      id: `${namespace}_hostel_north`,
      namespace,
      tenantId,
      code: 'DEMO-N',
      name: 'Demo North Residence (SYNTHETIC)',
      labelBadge: 'DEMO / SYNTHETIC',
      totalBlocks: 2,
      totalFloors: 3,
      declaredDemoCapacity: 96,
      isSyntheticDemo: true,
      disclaimer: 'Synthetic demonstration hostel; not an official SIT hostel name or capacity.',
    },
    {
      id: `${namespace}_hostel_central`,
      namespace,
      tenantId,
      code: 'DEMO-C',
      name: 'Demo Central Residence (SYNTHETIC)',
      labelBadge: 'DEMO / SYNTHETIC',
      totalBlocks: 2,
      totalFloors: 3,
      declaredDemoCapacity: 96,
      isSyntheticDemo: true,
      disclaimer: 'Synthetic demonstration hostel; not an official SIT hostel name or capacity.',
    },
    {
      id: `${namespace}_hostel_east`,
      namespace,
      tenantId,
      code: 'DEMO-E',
      name: 'Demo East Residence (SYNTHETIC)',
      labelBadge: 'DEMO / SYNTHETIC',
      totalBlocks: 2,
      totalFloors: 3,
      declaredDemoCapacity: 96,
      isSyntheticDemo: true,
      disclaimer: 'Synthetic demonstration hostel; not an official SIT hostel name or capacity.',
    },
  ];

  const blocks: SitSyntheticBlock[] = [];
  const floors: SitSyntheticFloor[] = [];
  const rooms: SitSyntheticRoom[] = [];
  const seats: SitSyntheticSeat[] = [];

  // Build 3 hostels x 2 blocks x 3 floors x 5 rooms = 90 rooms (mix of capacities 1/2/3/4 + maintenance rooms)
  let roomGlobalIdx = 0;
  for (const hostel of hostels) {
    for (const blockCode of ['A', 'B'] as const) {
      const blockId = `${hostel.id}_blk_${blockCode.toLowerCase()}`;
      blocks.push({
        id: blockId,
        namespace,
        tenantId,
        hostelId: hostel.id,
        code: blockCode,
        name: `Block ${blockCode} (Synthetic)`,
        isSyntheticDemo: true,
      });

      for (let floorNum = 1; floorNum <= 3; floorNum += 1) {
        const floorId = `${blockId}_fl_${floorNum}`;
        floors.push({
          id: floorId,
          namespace,
          tenantId,
          hostelId: hostel.id,
          blockId,
          floorNumber: floorNum,
          label: `Floor ${floorNum}`,
          isSyntheticDemo: true,
        });

        for (let r = 1; r <= 5; r += 1) {
          roomGlobalIdx += 1;
          const capacity: 1 | 2 | 3 | 4 =
            r === 1 ? 1 : r === 2 ? 2 : r === 3 ? 3 : 4;
          const isMaintenanceRoom = roomGlobalIdx % 18 === 0; // 5 rooms under maintenance
          const roomNumber = `${blockCode}-${floorNum}0${r}`;
          const roomId = `${floorId}_rm_${roomNumber.toLowerCase()}`;
          rooms.push({
            id: roomId,
            namespace,
            tenantId,
            hostelId: hostel.id,
            blockId,
            floorId,
            roomNumber,
            capacity,
            occupiedCount: 0,
            status: isMaintenanceRoom ? 'MAINTENANCE' : 'AVAILABLE',
            isSyntheticDemo: true,
          });

          for (let s = 1; s <= capacity; s += 1) {
            seats.push({
              id: `${roomId}_s${s}`,
              namespace,
              tenantId,
              hostelId: hostel.id,
              roomId,
              seatCode: `${roomNumber}-B${s}`,
              status: isMaintenanceRoom ? 'MAINTENANCE' : 'AVAILABLE',
              occupantStudentId: null,
              occupantUsn: null,
              isSyntheticDemo: true,
            });
          }
        }
      }
    }
  }

  // Staff / Wardens / Office / Maintenance Supervisors (synthetic)
  const staff: SitSyntheticStaff[] = [
    {
      id: `${namespace}_staff_chief`,
      namespace,
      tenantId,
      staffCode: 'DEMO-STF-001',
      fullName: 'Dr. Demo Chief Warden (Synthetic)',
      role: 'CHIEF_WARDEN',
      assignedHostelId: null,
      email: 'chief.warden@synthetic.sit-demo.dormex.local',
      phone: '+91-00000-90001',
      isSyntheticDemo: true,
    },
    {
      id: `${namespace}_staff_office_1`,
      namespace,
      tenantId,
      staffCode: 'DEMO-STF-002',
      fullName: 'Demo Hostel Office Coordinator (Synthetic)',
      role: 'HOSTEL_OFFICE',
      assignedHostelId: null,
      email: 'hostel.office@synthetic.sit-demo.dormex.local',
      phone: '+91-00000-90002',
      isSyntheticDemo: true,
    },
    ...hostels.map((h, i) => ({
      id: `${namespace}_staff_warden_${i + 1}`,
      namespace,
      tenantId,
      staffCode: `DEMO-STF-00${i + 3}`,
      fullName: `Prof. Demo Warden ${h.code} (Synthetic)`,
      role: 'WARDEN' as const,
      assignedHostelId: h.id,
      email: `warden.${h.code.toLowerCase()}@synthetic.sit-demo.dormex.local`,
      phone: `+91-00000-9000${i + 3}`,
      isSyntheticDemo: true as const,
    })),
    ...hostels.map((h, i) => ({
      id: `${namespace}_staff_deputy_${i + 1}`,
      namespace,
      tenantId,
      staffCode: `DEMO-STF-00${i + 6}`,
      fullName: `Demo Deputy Warden ${h.code} (Synthetic)`,
      role: 'DEPUTY_WARDEN' as const,
      assignedHostelId: h.id,
      email: `deputy.${h.code.toLowerCase()}@synthetic.sit-demo.dormex.local`,
      phone: `+91-00000-9000${i + 6}`,
      isSyntheticDemo: true as const,
    })),
    {
      id: `${namespace}_staff_maint_1`,
      namespace,
      tenantId,
      staffCode: 'DEMO-STF-009',
      fullName: 'Demo Maintenance Supervisor (Synthetic)',
      role: 'MAINTENANCE_SUPERVISOR',
      assignedHostelId: null,
      email: 'maintenance@synthetic.sit-demo.dormex.local',
      phone: '+91-00000-90009',
      isSyntheticDemo: true,
    },
  ];

  // Generate EXACTLY 300 valid synthetic students across all 13 official SIT departments
  const students: SitSyntheticStudent[] = [];
  const allocations: SitSyntheticAllocation[] = [];
  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const availableSeats = seats.filter((s) => s.status === 'AVAILABLE');
  let seatCursor = 0;
  let studentGlobalIdx = 0;

  for (const dept of SIT_OFFICIAL_DEPARTMENTS) {
    for (let seq = 1; seq <= dept.targetStudents; seq += 1) {
      studentGlobalIdx += 1;
      const seqPadded = String(seq).padStart(3, '0');
      const usn = `1SI23${dept.code}${seqPadded}`;
      const studentId = `${namespace}_stu_${usn.toLowerCase()}`;
      const first = FIRST_NAMES[(studentGlobalIdx * 7 + seq) % FIRST_NAMES.length];
      const last = LAST_NAMES[(studentGlobalIdx * 5 + dept.code.charCodeAt(0)) % LAST_NAMES.length];
      const fullName = `${first} ${last}`;
      const academicYear = (((studentGlobalIdx - 1) % 4) + 1) as 1 | 2 | 3 | 4;
      const semester = (academicYear * 2 - (studentGlobalIdx % 2)) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
      const section = (['A', 'B', 'C'] as const)[seq % 3];
      const email = `${usn.toLowerCase()}@synthetic.sit-demo.dormex.local`;
      const phone = `+91-00000-${String(10000 + studentGlobalIdx).padStart(5, '0')}`;

      // Keep a clean mix of statuses: ~62% allocated (leave plenty of open & partial rooms),
      // plus waitlisted, pending verification, withdrawn, and suspended edge cases.
      let status: SitSyntheticStudent['status'];
      let hostelId: string | null = null;
      let roomId: string | null = null;
      let seatId: string | null = null;

      if (studentGlobalIdx % 30 === 0) {
        status = 'SUSPENDED';
      } else if (studentGlobalIdx % 25 === 0) {
        status = 'WITHDRAWN';
      } else if (studentGlobalIdx % 7 === 0) {
        status = 'PENDING_VERIFICATION';
      } else if (seatCursor < availableSeats.length - 50 && studentGlobalIdx % 5 !== 0) {
        const seat = availableSeats[seatCursor];
        seatCursor += 1;
        seat.status = 'OCCUPIED';
        seat.occupantStudentId = studentId;
        seat.occupantUsn = usn;

        const room = roomById.get(seat.roomId)!;
        room.occupiedCount += 1;
        room.status = room.occupiedCount >= room.capacity ? 'OCCUPIED' : 'PARTIALLY_OCCUPIED';

        status = 'ALLOCATED';
        hostelId = seat.hostelId;
        roomId = seat.roomId;
        seatId = seat.id;

        allocations.push({
          id: `${namespace}_alloc_${String(allocations.length + 1).padStart(3, '0')}`,
          namespace,
          tenantId,
          cycleId: `${namespace}_cycle_2026_27`,
          studentId,
          usn,
          hostelId: seat.hostelId,
          roomId: seat.roomId,
          seatId: seat.id,
          status: 'CONFIRMED',
          allocatedAt: isoAt(60 + studentGlobalIdx * 2),
          isSyntheticDemo: true,
        });
      } else {
        status = 'ACTIVE_WAITLIST';
      }

      students.push({
        id: studentId,
        namespace,
        tenantId,
        usn,
        fullName,
        departmentCode: dept.code,
        departmentName: dept.name,
        academicYear,
        semester,
        section,
        email,
        phone,
        status,
        hostelId,
        roomId,
        seatId,
        isSyntheticDemo: true,
        createdAt: isoAt(studentGlobalIdx),
        updatedAt: isoAt(studentGlobalIdx + 120),
      });
    }
  }

  const allocatedStudents = students.filter((s) => s.status === 'ALLOCATED');

  // Notices (public + hostel, multiple statuses)
  const notices: SitSyntheticNotice[] = [
    {
      id: `${namespace}_notice_01`,
      namespace,
      tenantId,
      scope: 'PUBLIC',
      hostelId: null,
      title: 'DEMO: Synthetic Allocation Cycle Open',
      body: 'Synthetic demonstration notice for QA testing of public portal announcement feeds.',
      status: 'PUBLISHED',
      pinned: true,
      publishedByStaffId: staff[0].id,
      createdAt: isoAt(15),
      isSyntheticDemo: true,
    },
    {
      id: `${namespace}_notice_02`,
      namespace,
      tenantId,
      scope: 'PUBLIC',
      hostelId: null,
      title: 'DEMO: Document Verification Checklist (Synthetic)',
      body: 'Synthetic reminder covering verification workflow testing across student queues.',
      status: 'PUBLISHED',
      pinned: false,
      publishedByStaffId: staff[1].id,
      createdAt: isoAt(45),
      isSyntheticDemo: true,
    },
    {
      id: `${namespace}_notice_03`,
      namespace,
      tenantId,
      scope: 'HOSTEL',
      hostelId: hostels[0].id,
      title: 'DEMO: Scheduled Electrical Inspection (Block A)',
      body: 'Synthetic hostel-scoped notice testing scoped visibility and dismissal controls.',
      status: 'PUBLISHED',
      pinned: false,
      publishedByStaffId: staff[2].id,
      createdAt: isoAt(180),
      isSyntheticDemo: true,
    },
    {
      id: `${namespace}_notice_04`,
      namespace,
      tenantId,
      scope: 'HOSTEL',
      hostelId: hostels[1].id,
      title: 'DEMO: Draft Quiet Hours Advisory',
      body: 'Unpublished draft notice for lifecycle testing.',
      status: 'DRAFT',
      pinned: false,
      publishedByStaffId: staff[3].id,
      createdAt: isoAt(210),
      isSyntheticDemo: true,
    },
    {
      id: `${namespace}_notice_05`,
      namespace,
      tenantId,
      scope: 'PUBLIC',
      hostelId: null,
      title: 'DEMO: Archived Orientation Schedule',
      body: 'Expired notice retained to verify date filtering and archive behavior.',
      status: 'EXPIRED',
      pinned: false,
      publishedByStaffId: staff[0].id,
      createdAt: isoAt(-1440),
      isSyntheticDemo: true,
    },
  ];

  // Maintenance Requests (all statuses & categories)
  const maintStatuses = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'REJECTED'] as const;
  const maintCategories = ['ELECTRICAL', 'PLUMBING', 'CARPENTRY', 'NETWORK', 'CLEANING'] as const;
  const maintPriorities = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
  const maintenanceRequests: SitSyntheticMaintenanceRequest[] = allocatedStudents
    .slice(0, 20)
    .map((s, idx) => ({
      id: `${namespace}_maint_${String(idx + 1).padStart(3, '0')}`,
      namespace,
      tenantId,
      studentId: s.id,
      hostelId: s.hostelId!,
      roomId: s.roomId!,
      category: maintCategories[idx % maintCategories.length],
      priority: maintPriorities[idx % maintPriorities.length],
      title: `DEMO: ${maintCategories[idx % maintCategories.length]} check #${idx + 1}`,
      description: `Synthetic maintenance request for ${s.usn} covering workflow status transitions.`,
      status: maintStatuses[idx % maintStatuses.length],
      assignedStaffId: idx % 5 === 0 ? null : staff[staff.length - 1].id,
      createdAt: isoAt(400 + idx * 10),
      updatedAt: isoAt(460 + idx * 10),
      isSyntheticDemo: true,
    }));

  // Complaints (all statuses & categories)
  const complaintStatuses = ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] as const;
  const complaintCategories = [
    'MAINTENANCE',
    'MESS_DEMO',
    'NOISE',
    'SECURITY',
    'ADMINISTRATIVE',
  ] as const;
  const complaints: SitSyntheticComplaint[] = students.slice(0, 16).map((s, idx) => ({
    id: `${namespace}_comp_${String(idx + 1).padStart(3, '0')}`,
    namespace,
    tenantId,
    studentId: s.id,
    category: complaintCategories[idx % complaintCategories.length],
    title: `DEMO: Synthetic complaint #${idx + 1}`,
    description: `Synthetic grievance submitted for QA validation of triage, status transitions, and RBAC.`,
    status: complaintStatuses[idx % complaintStatuses.length],
    createdAt: isoAt(600 + idx * 15),
    updatedAt: isoAt(660 + idx * 15),
    isSyntheticDemo: true,
  }));

  // Student Requests (room change, leave, bonafide, exception)
  const reqTypes = ['ROOM_CHANGE', 'LEAVE_PASS', 'BONAFIDE_LETTER', 'HOSTEL_EXCEPTION'] as const;
  const reqStatuses = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
  const studentRequests: SitSyntheticStudentRequest[] = students.slice(5, 25).map((s, idx) => ({
    id: `${namespace}_req_${String(idx + 1).padStart(3, '0')}`,
    namespace,
    tenantId,
    studentId: s.id,
    requestType: reqTypes[idx % reqTypes.length],
    summary: `DEMO: Synthetic ${reqTypes[idx % reqTypes.length]} request for ${s.usn}.`,
    status: reqStatuses[idx % reqStatuses.length],
    reviewedByStaffId: idx % 4 === 0 ? null : staff[1].id,
    createdAt: isoAt(800 + idx * 12),
    updatedAt: isoAt(860 + idx * 12),
    isSyntheticDemo: true,
  }));

  // Notifications
  const notifications: SitSyntheticNotification[] = students.slice(0, 30).map((s, idx) => ({
    id: `${namespace}_notif_${String(idx + 1).padStart(3, '0')}`,
    namespace,
    tenantId,
    recipientStudentId: s.id,
    title:
      s.status === 'ALLOCATED'
        ? 'DEMO: Room Seat Confirmed'
        : 'DEMO: Queue Status Update',
    message: `Synthetic notification for ${s.usn} (${s.status}).`,
    read: idx % 2 === 0,
    createdAt: isoAt(900 + idx * 5),
    isSyntheticDemo: true,
  }));

  // Activity History & Hash-Chained Audit Records
  const activityHistory: SitSyntheticActivityEvent[] = allocations.slice(0, 25).map((a, idx) => ({
    id: `${namespace}_act_${String(idx + 1).padStart(3, '0')}`,
    namespace,
    tenantId,
    actorId: staff[1].id,
    action: 'ALLOCATION_CONFIRMED',
    targetType: 'SEAT',
    targetId: a.seatId,
    timestamp: a.allocatedAt,
    isSyntheticDemo: true,
  }));

  const auditRecords: SitSyntheticAuditRecord[] = [];
  let prevHash = 'GENESIS_HASH_SIT_DEMO_V1';
  const auditSeeds = [
    { eventType: 'SEED_INITIALIZED', entityId: institution.id, actorId: staff[0].id },
    ...allocations.slice(0, 14).map((a) => ({
      eventType: 'SEAT_ALLOCATED',
      entityId: a.seatId,
      actorId: staff[1].id,
    })),
  ];

  auditSeeds.forEach((item, idx) => {
    const seq = idx + 1;
    const timestamp = isoAt(1000 + idx * 3);
    const payload = `${seq}|${namespace}|${tenantId}|${item.eventType}|${item.entityId}|${prevHash}|${timestamp}`;
    const eventHash = sha256(payload);
    auditRecords.push({
      seq,
      id: `${namespace}_audit_${String(seq).padStart(4, '0')}`,
      namespace,
      tenantId,
      actorId: item.actorId,
      eventType: item.eventType,
      entityId: item.entityId,
      previousHash: prevHash,
      eventHash,
      timestamp,
      isSyntheticDemo: true,
    });
    prevHash = eventHash;
  });

  const dashboardStats = {
    totalStudents: students.length,
    departmentsCovered: new Set(students.map((s) => s.departmentCode)).size,
    totalHostels: hostels.length,
    totalRooms: rooms.length,
    totalSeats: seats.length,
    occupiedSeats: seats.filter((s) => s.status === 'OCCUPIED').length,
    availableSeats: seats.filter((s) => s.status === 'AVAILABLE').length,
    maintenanceSeats: seats.filter((s) => s.status === 'MAINTENANCE').length,
    openComplaints: complaints.filter((c) => c.status === 'OPEN').length,
    pendingStudentRequests: studentRequests.filter((r) => r.status === 'PENDING').length,
  };

  const checksumSha256 = sha256(
    JSON.stringify({
      namespace,
      seedVersion: SIT_SEED_VERSION,
      studentUsns: students.map((s) => s.usn),
      allocationIds: allocations.map((a) => a.id),
      seatStates: seats.map((s) => `${s.id}:${s.status}:${s.occupantStudentId ?? ''}`),
      lastAuditHash: prevHash,
    })
  );

  return {
    institution,
    departments: [...SIT_OFFICIAL_DEPARTMENTS],
    hostels,
    blocks,
    floors,
    rooms,
    seats,
    staff,
    students,
    allocations,
    notices,
    maintenanceRequests,
    complaints,
    studentRequests,
    notifications,
    activityHistory,
    auditRecords,
    dashboardStats,
    checksumSha256,
  };
}

export interface ValidationIssue {
  code: string;
  entity: string;
  message: string;
}

export interface StudentCandidate {
  usn?: unknown;
  fullName?: unknown;
  departmentCode?: unknown;
  email?: unknown;
  phone?: unknown;
  status?: unknown;
  tenantId?: unknown;
  isSyntheticDemo?: unknown;
}

const ALLOWED_DEPT_CODES = new Set<string>(SIT_OFFICIAL_DEPARTMENTS.map((d) => d.code));
const ALLOWED_STUDENT_STATUSES = new Set<string>([
  'ALLOCATED',
  'ACTIVE_WAITLIST',
  'PENDING_VERIFICATION',
  'WITHDRAWN',
  'SUSPENDED',
]);

export function validateSitStudentRecord(candidate: StudentCandidate): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof candidate.usn !== 'string' || !SYNTHETIC_USN_REGEX.test(candidate.usn)) {
    issues.push({
      code: 'INVALID_USN',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'USN must match 1SI23<OFFICIAL_SIT_DEPT><3-digit-seq>.',
    });
  }
  if (
    typeof candidate.departmentCode !== 'string' ||
    !ALLOWED_DEPT_CODES.has(candidate.departmentCode)
  ) {
    issues.push({
      code: 'INVALID_DEPARTMENT',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'Department code must be one of the 13 official SIT departments.',
    });
  } else if (
    typeof candidate.usn === 'string' &&
    !candidate.usn.startsWith(`1SI23${candidate.departmentCode}`)
  ) {
    issues.push({
      code: 'USN_DEPARTMENT_MISMATCH',
      entity: candidate.usn,
      message: 'USN department prefix must match departmentCode.',
    });
  }
  if (
    typeof candidate.fullName !== 'string' ||
    candidate.fullName.trim().length < 2 ||
    candidate.fullName.length > 120
  ) {
    issues.push({
      code: 'INVALID_NAME',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'fullName must be a string between 2 and 120 characters.',
    });
  }
  if (typeof candidate.email !== 'string' || !SYNTHETIC_EMAIL_REGEX.test(candidate.email)) {
    issues.push({
      code: 'INVALID_EMAIL',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'Synthetic student email must use @synthetic.sit-demo.dormex.local domain.',
    });
  }
  if (typeof candidate.phone !== 'string' || !SYNTHETIC_PHONE_REGEX.test(candidate.phone)) {
    issues.push({
      code: 'INVALID_PHONE',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'Synthetic student phone must use reserved +91-00000-XXXXX range.',
    });
  }
  if (typeof candidate.status !== 'string' || !ALLOWED_STUDENT_STATUSES.has(candidate.status)) {
    issues.push({
      code: 'INVALID_STATUS',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'Invalid student lifecycle status.',
    });
  }
  if (candidate.isSyntheticDemo !== true) {
    issues.push({
      code: 'MISSING_SYNTHETIC_FLAG',
      entity: String(candidate.usn ?? 'unknown'),
      message: 'Synthetic seed records must explicitly set isSyntheticDemo: true.',
    });
  }
  return issues;
}

export function validateSitDataset(dataset: SitSyntheticDataset): {
  valid: boolean;
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];

  if (dataset.students.length !== SIT_EXPECTED_STUDENT_COUNT) {
    issues.push({
      code: 'STUDENT_COUNT_MISMATCH',
      entity: 'students',
      message: `Expected exactly ${SIT_EXPECTED_STUDENT_COUNT} students, got ${dataset.students.length}.`,
    });
  }

  const seenUsns = new Set<string>();
  const deptCounts = new Map<string, number>();
  for (const stu of dataset.students) {
    issues.push(...validateSitStudentRecord(stu));
    if (seenUsns.has(stu.usn)) {
      issues.push({
        code: 'DUPLICATE_USN',
        entity: stu.usn,
        message: `Duplicate USN detected: ${stu.usn}`,
      });
    }
    seenUsns.add(stu.usn);
    deptCounts.set(stu.departmentCode, (deptCounts.get(stu.departmentCode) ?? 0) + 1);
  }

  // Verify all 13 official SIT departments are present with sequential 001..N USNs
  for (const dept of SIT_OFFICIAL_DEPARTMENTS) {
    const count = deptCounts.get(dept.code) ?? 0;
    if (count !== dept.targetStudents) {
      issues.push({
        code: 'DEPT_QUOTA_MISMATCH',
        entity: dept.code,
        message: `Department ${dept.code} expected ${dept.targetStudents} students, found ${count}.`,
      });
    }
    for (let i = 1; i <= dept.targetStudents; i += 1) {
      const expectedUsn = `1SI23${dept.code}${String(i).padStart(3, '0')}`;
      if (!seenUsns.has(expectedUsn)) {
        issues.push({
          code: 'NON_SEQUENTIAL_USN',
          entity: expectedUsn,
          message: `Missing sequential USN ${expectedUsn}.`,
        });
      }
    }
  }

  // Verify seat occupancy <-> allocation <-> student consistency (zero double allocations)
  const seatMap = new Map(dataset.seats.map((s) => [s.id, s]));
  const roomMap = new Map(dataset.rooms.map((r) => [r.id, r]));
  const studentMap = new Map(dataset.students.map((s) => [s.id, s]));
  const allocatedSeatIds = new Set<string>();
  const allocatedStudentIds = new Set<string>();

  for (const alloc of dataset.allocations) {
    if (allocatedSeatIds.has(alloc.seatId)) {
      issues.push({
        code: 'DOUBLE_ALLOCATED_SEAT',
        entity: alloc.seatId,
        message: `Seat ${alloc.seatId} appears in multiple active allocations.`,
      });
    }
    if (allocatedStudentIds.has(alloc.studentId)) {
      issues.push({
        code: 'DOUBLE_ALLOCATED_STUDENT',
        entity: alloc.studentId,
        message: `Student ${alloc.studentId} appears in multiple active allocations.`,
      });
    }
    allocatedSeatIds.add(alloc.seatId);
    allocatedStudentIds.add(alloc.studentId);

    const seat = seatMap.get(alloc.seatId);
    const room = roomMap.get(alloc.roomId);
    const stu = studentMap.get(alloc.studentId);
    if (!seat || seat.status !== 'OCCUPIED' || seat.occupantStudentId !== alloc.studentId) {
      issues.push({
        code: 'SEAT_ALLOCATION_DRIFT',
        entity: alloc.id,
        message: `Seat ${alloc.seatId} state does not match allocation ${alloc.id}.`,
      });
    }
    if (!room || room.status === 'MAINTENANCE') {
      issues.push({
        code: 'MAINTENANCE_ROOM_ALLOCATED',
        entity: alloc.id,
        message: `Allocation ${alloc.id} targets a missing or maintenance room ${alloc.roomId}.`,
      });
    }
    if (!stu || stu.status !== 'ALLOCATED' || stu.seatId !== alloc.seatId) {
      issues.push({
        code: 'STUDENT_ALLOCATION_DRIFT',
        entity: alloc.id,
        message: `Student ${alloc.studentId} state does not match allocation ${alloc.id}.`,
      });
    }
  }

  for (const room of dataset.rooms) {
    const occupiedInRoom = dataset.seats.filter(
      (s) => s.roomId === room.id && s.status === 'OCCUPIED'
    ).length;
    if (occupiedInRoom !== room.occupiedCount || occupiedInRoom > room.capacity) {
      issues.push({
        code: 'ROOM_CAPACITY_DRIFT',
        entity: room.id,
        message: `Room ${room.id} occupiedCount=${room.occupiedCount}, actual=${occupiedInRoom}, capacity=${room.capacity}.`,
      });
    }
  }

  // Verify SHA-256 hash chain continuity on audit records
  let expectedPrevHash = 'GENESIS_HASH_SIT_DEMO_V1';
  for (const rec of dataset.auditRecords) {
    if (rec.previousHash !== expectedPrevHash) {
      issues.push({
        code: 'AUDIT_CHAIN_BROKEN',
        entity: rec.id,
        message: `Audit record seq=${rec.seq} previousHash mismatch.`,
      });
    }
    const recomputed = sha256(
      `${rec.seq}|${rec.namespace}|${rec.tenantId}|${rec.eventType}|${rec.entityId}|${rec.previousHash}|${rec.timestamp}`
    );
    if (recomputed !== rec.eventHash) {
      issues.push({
        code: 'AUDIT_HASH_MISMATCH',
        entity: rec.id,
        message: `Audit record seq=${rec.seq} hash tampering detected.`,
      });
    }
    expectedPrevHash = rec.eventHash;
  }

  return { valid: issues.length === 0, issues };
}

export interface NegativeTestFixture {
  fixtureId: string;
  category:
    | 'INVALID_USN'
    | 'INVALID_EMAIL'
    | 'MISSING_FIELDS'
    | 'DUPLICATE_USN'
    | 'CONFLICTING_ALLOCATION'
    | 'UNAVAILABLE_RESOURCE'
    | 'OVERSIZED_PAYLOAD'
    | 'INVALID_STATUS_TRANSITION';
  expectedFailureCode: string;
  payload: Record<string, unknown>;
}

/**
 * Isolated malformed / negative test fixtures.
 * NEVER mixed into `generateSitSyntheticDataset()`.
 */
export function generateNegativeTestFixtures(): NegativeTestFixture[] {
  return [
    {
      fixtureId: 'neg_invalid_usn_01',
      category: 'INVALID_USN',
      expectedFailureCode: 'INVALID_USN',
      payload: {
        usn: 'BAD_USN_999',
        fullName: 'Synthetic Invalid USN',
        departmentCode: 'CS',
        email: 'bad.usn@synthetic.sit-demo.dormex.local',
        phone: '+91-00000-00001',
        status: 'ACTIVE_WAITLIST',
        isSyntheticDemo: true,
      },
    },
    {
      fixtureId: 'neg_unknown_dept_02',
      category: 'INVALID_USN',
      expectedFailureCode: 'INVALID_DEPARTMENT',
      payload: {
        usn: '1SI23XX001',
        fullName: 'Synthetic Unknown Dept',
        departmentCode: 'XX',
        email: 'unknown.dept@synthetic.sit-demo.dormex.local',
        phone: '+91-00000-00002',
        status: 'ACTIVE_WAITLIST',
        isSyntheticDemo: true,
      },
    },
    {
      fixtureId: 'neg_invalid_email_03',
      category: 'INVALID_EMAIL',
      expectedFailureCode: 'INVALID_EMAIL',
      payload: {
        usn: '1SI23CS999',
        fullName: 'Synthetic Real Domain Blocked',
        departmentCode: 'CS',
        email: 'student@gmail.com',
        phone: '+91-00000-00003',
        status: 'ACTIVE_WAITLIST',
        isSyntheticDemo: true,
      },
    },
    {
      fixtureId: 'neg_missing_fields_04',
      category: 'MISSING_FIELDS',
      expectedFailureCode: 'INVALID_NAME',
      payload: {
        usn: '1SI23EC998',
        departmentCode: 'EC',
        email: 'missing.fields@synthetic.sit-demo.dormex.local',
        phone: '+91-00000-00004',
        status: 'ACTIVE_WAITLIST',
        isSyntheticDemo: true,
      },
    },
    {
      fixtureId: 'neg_duplicate_usn_05',
      category: 'DUPLICATE_USN',
      expectedFailureCode: 'DUPLICATE_USN',
      payload: {
        usn: '1SI23CS001',
        fullName: 'Duplicate Collision Fixture',
        departmentCode: 'CS',
        email: 'dup.cs001@synthetic.sit-demo.dormex.local',
        phone: '+91-00000-00005',
        status: 'ACTIVE_WAITLIST',
        isSyntheticDemo: true,
      },
    },
    {
      fixtureId: 'neg_conflicting_alloc_06',
      category: 'CONFLICTING_ALLOCATION',
      expectedFailureCode: 'SEAT_ALREADY_OCCUPIED',
      payload: {
        seatId: `${SIT_DEMO_NAMESPACE}_hostel_north_blk_a_fl_1_rm_a-101_s1`,
        studentA: `${SIT_DEMO_NAMESPACE}_stu_1si23cs001`,
        studentB: `${SIT_DEMO_NAMESPACE}_stu_1si23cs002`,
      },
    },
    {
      fixtureId: 'neg_maintenance_resource_07',
      category: 'UNAVAILABLE_RESOURCE',
      expectedFailureCode: 'RESOURCE_IN_MAINTENANCE',
      payload: {
        roomStatus: 'MAINTENANCE',
        requestedAction: 'CONFIRM_ALLOCATION',
      },
    },
    {
      fixtureId: 'neg_oversized_payload_08',
      category: 'OVERSIZED_PAYLOAD',
      expectedFailureCode: 'PAYLOAD_TOO_LARGE',
      payload: {
        title: 'T'.repeat(220),
        description: 'D'.repeat(4000),
      },
    },
    {
      fixtureId: 'neg_invalid_status_transition_09',
      category: 'INVALID_STATUS_TRANSITION',
      expectedFailureCode: 'INVALID_STATUS_TRANSITION',
      payload: {
        entity: 'complaint',
        fromStatus: 'RESOLVED',
        toStatus: 'OPEN',
        attemptedBy: 'ORDINARY_USER',
      },
    },
  ];
}
