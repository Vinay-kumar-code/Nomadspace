export type UserRole = 'traveler' | 'creator' | 'local_guide' | 'business' | 'destination_manager' | 'admin';
export type AccountType = 'traveler' | 'local_guide' | 'business' | 'destination_manager';

export interface GuideVerificationRequest {
  id: string;
  guideName: string;
  username: string;
  avatarUrl: string;
  circuits: string[];
  idProofType: string;
  idProofNumber: string;
  experienceYears: number;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  phone: string;
  homeCity: string;
  bio?: string;
  rejectionReason?: string;
}

export interface FlaggedContentItem {
  id: string;
  contentType: 'reel' | 'question' | 'review';
  contentId: string;
  titleOrCaption: string;
  authorUsername: string;
  reportedBy: string;
  reason: string;
  reportedAt: string;
  status: 'pending' | 'dismissed' | 'removed';
  destinationName?: string;
}

export type ContentFormat = 'reel' | 'carousel_note' | 'quick_tip';
export type PublicProfileField = 'homeCity' | 'bio' | 'languagesSpoken';
export type ProfileMention = { id: string; handle: string };
export type ListingStatus = 'draft' | 'published' | 'paused';
export type TourDetails = {
  departures?: { date: string; seats: number }[];
  departureDate?: string;
  meetingPoint?: string;
  priceBasis?: 'Per person' | 'Per group' | 'Per night';
  included?: string;
  accessibility?: string;
};
export type ActivityKind = 'replies' | 'mentions' | 'updates';
export type ActivityItem = {
  id: string; kind: ActivityKind; authorName: string; title: string; createdAt: string;
  read: boolean; postId?: string; destinationId?: string;
};
export type ContentReportKind = 'posts' | 'comments' | 'listings' | 'reviews' | 'questions' | 'updates';
export type ContentReport = {
  kind: ContentReportKind; target: string; title: string; reason: string; detail: string;
  createdAt: string; reporter: string; reviewed: boolean; hidden: boolean;
};
export type EditorialRequest = {
  accountId: string; accountName: string; target: string; kind: 'guide' | 'claim' | 'transfer';
  status: 'pending' | 'approved' | 'rejected' | 'revoked'; updatedAt: string;
  evidence?: string; placeName?: string; expiresAt?: string; from?: string;
};

export interface GearTag {
  id: string;
  name: string;
  brand: string;
  priceInr: number;
  affiliateUrl: string;
  imageUrl: string;
  category: 'Rucksack' | 'Riding Gear' | 'Camera & Drone' | 'Footwear' | 'Electronics';
}

export interface Profile {
  id: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  bio: string;
  activeRole: UserRole;
  homeCity: string;
  isVerifiedGuide: boolean;
  guideCircuits: string[]; // e.g. ['Spiti Valley', 'Old Delhi Street Food', 'Ziro Valley']
  credibilityScore: number; // upvotes & helpfulness
  passportStampsCount: number;
  languagesSpoken: string[];
  publicFields?: PublicProfileField[];
  contactPhone?: string;
  visitedStates: string[];
  stats: {
    tripsCompleted: number;
    spotsSaved: number;
    contributions: number;
    guideToursLed?: number;
  };
}

export interface Post {
  replyPolicy?: 'everyone' | 'followers' | 'closed';
  reelCaptions?: string;
  reelCover?: string;
  scheduledAt?: string;
  id: string;
  author: Profile;
  destinationId?: string;
  spotName: string;
  state: string;
  region: string;
  caption: string;
  sticker?: string;
  mentions?: ProfileMention[];
  format: ContentFormat;
  videoUrl?: string; // Cloudflare Stream adaptive HLS or fallback MP4
  thumbnailUrl?: string;
  carouselImages?: string[];
  photoDescriptions?: string[];
  costInInr?: number;
  bestTimeToVisit?: string;
  safetyTips?: string;
  howToReach?: string;
  connectivitySignal?: string;
  latitude?: number;
  longitude?: number;
  taggedGear?: GearTag[];
  likesCount: number;
  savesCount: number;
  sharesCount: number;
  viewsCount: number;
  commentsCount: number;
  isLiked?: boolean;
  isSaved?: boolean;
  isStaffPick?: boolean;
  createdAt: string;
}

export type StoryEdit = {
  replyPolicy?: Post['replyPolicy'];
  caption: string;
  sticker?: string;
  destinationId?: string;
  spotName?: string;
  costInInr?: number | null;
  howToReach?: string;
  photoDescriptions?: string[];
};

export interface PhotoCredit { author: string; source: string; license: string; licenseUrl: string }

export interface DestinationGalleryPhoto {
  id: string;
  src: string;
  alt: string;
  credit: PhotoCredit;
}

export type DestinationCategory = 'Heritage' | 'Nature' | 'Wildlife' | 'Beach' | 'Mountains' | 'Culture' | 'City';

export interface DestinationFacts {
  stepFreeEntrance?: string;
  pathSurface?: string;
  accessibleToilets?: string;
  visitMinutes?: number;
  hours?: string;
  fees?: string;
  permits?: string;
  accessibility?: string;
  arrival?: string;
  sourceUrl: string;
  checkedOn: string;
}

export interface DestinationHub {
  walkingStops?: { name: string; latitude?: number; longitude?: number }[];
  id: string;
  slug: string;
  name: string;
  state: string;
  region: string;
  tagline: string;
  coverImage: string;
  galleryImages: string[];
  galleryPhotos?: DestinationGalleryPhoto[];
  latitude: number;
  longitude: number;
  overview: string;
  bestTimeToVisit: string;
  seasonalWeather: {
    summer: string;
    monsoon?: string;
    winter: string;
  };
  permitsRequired?: string;
  culturalEtiquette?: string;
  scamAlerts?: string;
  emergencyContacts: {
    police: string;
    medical: string;
    disaster?: string;
    touristHelpline?: string;
  };
  connectivityInfo: {
    jio: string;
    airtel: string;
    bsnl: string;
  };
  estimatedDailyBudgetInr: number;
  isFeatured?: boolean;
  topSpotsCount: number;
  guideCount: number;
  averageRating?: number;
  reviewsCount?: number;
  openingHours?: string;
  sourceUrl?: string;
  photoCredit?: PhotoCredit;
  category?: DestinationCategory;
  bestMonths?: number[];
  facts?: DestinationFacts;
}

export interface DestinationUpdate {
  id: string;
  destinationId: string;
  author: Profile;
  category: 'Weather' | 'Opening hours' | 'Travel advisory' | 'Local news';
  title: string;
  detail: string;
  createdAt: string;
  sourceUrl?: string;
  startsOn?: string;
  endsOn?: string;
  editedAt?: string;
}

export interface DestinationListing {
  confirmedAt?: string;
  id: string;
  destinationId: string;
  author: Profile;
  category: 'Tour package' | 'Hotel or stay' | 'Travel agency' | 'Food and drink' | 'Local service';
  title: string;
  detail: string;
  duration?: string;
  priceInr?: number;
  contactUrl?: string;
  status?: ListingStatus;
  tourDetails?: TourDetails;
  createdAt: string;
}

export interface DestinationReview {
  id: string;
  destinationId: string;
  destinationName: string;
  author: Profile;
  rating: number;
  title: string;
  reviewText: string;
  photos?: string[];
  visitMonth?: string;
  travelType?: 'Solo' | 'Family' | 'Couple' | 'Friends';
  helpfulCount: number;
  isHelpful?: boolean;
  travelTips?: string;
  createdAt: string;
}

export interface QAReply {
  id: string;
  threadId: string;
  author: Profile;
  replyText: string;
  isVerifiedLocalReply: boolean;
  upvotesCount: number;
  isUpvoted?: boolean;
  createdAt: string;
}

export interface QAThread {
  id: string;
  author: Profile;
  destinationName: string;
  title: string;
  category: 'Road Conditions' | 'Safety' | 'Food & Stays' | 'Permits & Weather' | 'Local Culture';
  latitude: number;
  longitude: number;
  status: 'active' | 'resolved';
  upvotesCount: number;
  repliesCount: number;
  isUpvoted?: boolean;
  replies: QAReply[];
  acceptedReplyId?: string;
  createdAt: string;
}

export interface TripStop {
  progress?: 'planned' | 'done' | 'skipped' | 'moved';
  id: string;
  tripId: string;
  postId?: string;
  destinationId?: string;
  custom?: boolean;
  spotName: string;
  state: string;
  dayNumber: number;
  orderInDay: number;
  notes?: string;
  stayMinutes: number;
  latitude?: number;
  longitude?: number;
  costInInr?: number;
  thumbnailUrl?: string;
}

export const expenseCategories = ['Transport', 'Stay', 'Food', 'Activities', 'Other'] as const;

export interface TripExpense {
  id: string;
  label: string;
  category: typeof expenseCategories[number];
  amountInr: number;
}

export interface Trip {
  checklist?: { id: string; text: string; category: 'Packing' | 'Booking'; checked: boolean }[];
  reservations?: { id: string; kind: 'Train' | 'Flight' | 'Hotel'; label: string; reference: string }[];
  splitCount?: number;
  id: string;
  title: string;
  description: string;
  startDate?: string;
  endDate?: string;
  dayTitles?: Record<number, string>;
  expenses?: TripExpense[];
  totalBudgetInr: number;
  isPublic: boolean;
  shareSlug: string;
  stops: TripStop[];
  createdAt: string;
}

export interface SavedCollection {
  id: string;
  name: string;
  places: string[];
  stories: string[];
}

export interface SharedJourney {
  title: string;
  startDate?: string;
  dayTitles?: Record<number, string>;
  stops: Pick<TripStop, 'id' | 'spotName' | 'state' | 'dayNumber' | 'stayMinutes' | 'latitude' | 'longitude' | 'notes'>[];
  totalBudgetInr?: number;
  expiresAt: string;
}

export interface JourneyShareStatus {
  token?: string;
  expiresAt?: string;
}

export interface CampaignCheckpoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  badgeName: string;
  isCompleted?: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  username: string;
  fullName: string;
  avatarUrl: string;
  points: number;
  badgesUnlocked: number;
  badgeTier: 'Gold Explorer' | 'Silver Trailblazer' | 'Bronze Wanderer';
}

export interface Campaign {
  id: string;
  title: string;
  slug: string;
  description: string;
  organizerName: string;
  bannerImage: string;
  startDate: string;
  endDate: string;
  daysRemaining: number;
  rewardDescription: string;
  checkpoints: CampaignCheckpoint[];
  status: 'upcoming' | 'active' | 'concluded';
  participantsCount: number;
  totalCheckins: number;
  leaderboard: LeaderboardEntry[];
}

export interface SponsoredStay {
  id: string;
  destinationId: string;
  destinationName: string;
  name: string;
  stayType: 'homestay' | 'boutique_hotel' | 'hostel' | 'campsite' | 'heritage_haveli';
  pricePerNightInr: number;
  rating: number;
  reviewsCount: number;
  bookingUrl: string;
  imageUrl: string;
  amenities: string[];
  isVerifiedPartner: boolean;
  tagline: string;
}
