// Shapes of Tonal's private API responses, limited to the fields this server reads.

/** GET /v6/users/{userId} and /v6/users/userinfo */
export interface TonalUser {
  id: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  username?: string;
  gender?: string;
  heightInches?: number | null;
  weightPounds?: number | null;
  dateOfBirth?: string;
  workoutsPerWeek?: number | null;
  workoutDurationMin?: number;
  workoutDurationMax?: number;
  location?: string;
  createdAt?: string;
}

/** GET /v6/movements */
export interface Movement {
  id: string;
  name: string;
  shortName: string;
  muscleGroups: string[];
  onMachine: boolean;
  inFreeLift?: boolean;
  countReps: boolean;
  isTwoSided?: boolean;
  isBilateral?: boolean;
  isAlternating: boolean;
  descriptionHow?: string;
  descriptionWhy?: string;
  skillLevel?: number;
  publishState?: string;
  bodyRegionDisplay?: string;
  onMachineInfo?: {
    accessory?: string | null;
    resistanceType?: string;
    spotterDisabled?: boolean;
    eccentricDisabled?: boolean;
    chainsDisabled?: boolean;
    burnoutDisabled?: boolean;
  };
}

/** GET /v6/users/{userId}/strength-scores/current */
export interface StrengthScore {
  strengthBodyRegion: string;
  bodyRegionDisplay: string;
  score: number;
}

/** GET /v6/users/{userId}/strength-scores/distribution */
export interface StrengthDistribution {
  overallScore: number;
  percentile: number;
}

/** GET /v6/users/{userId}/strength-scores/history */
export interface StrengthScoreHistoryEntry {
  workoutActivityId?: string;
  upper: number;
  lower: number;
  core: number;
  overall: number;
  activityTime: string;
}

/** GET /v6/users/{userId}/muscle-readiness/current: muscle group → 0-100 */
export type MuscleReadiness = Record<string, number>;

/** GET /v6/users/{userId}/workout-summaries: Tonal workouts only, newest first, paged with pg-* headers */
export interface WorkoutSummary {
  id: string;
  name?: string;
  workoutId?: string;
  isGuidedWorkout?: boolean;
  isInProgram?: boolean;
  localTimestamp?: string;
  timestamp?: string;
  targetArea?: string;
  duration?: number;
  timeUnderTension?: number;
  totalReps?: number;
  totalVolume?: number;
  level?: string;
  workoutType?: string;
  completed?: boolean;
}

/** GET /v6/users/{userId}/workout-activities[/{activityId}]: the list is oldest first, paged with pg-* headers */
export interface WorkoutActivityDetail {
  id: string;
  workoutId: string;
  workoutType?: string;
  timezone?: string;
  beginTime: string;
  endTime?: string;
  totalDuration?: number;
  activeDuration?: number;
  restDuration?: number;
  totalMovements?: number;
  totalSets?: number;
  totalReps?: number;
  totalVolume?: number;
  percentCompleted?: number;
  workoutSetActivity?: SetActivity[];
}

export interface SetActivity {
  movementId: string;
  /** Tonal omits this for alternating-side follow-ups, burnouts and drop sets. */
  prescribedReps?: number;
  prescribedDuration?: number;
  repetition?: number;
  repetitionTotal?: number;
  blockNumber?: number;
  setGroup?: number;
  spotter?: boolean;
  eccentric?: boolean;
  chains?: boolean;
  burnout?: boolean;
  dropSet?: boolean;
  warmUp?: boolean;
  /** Single-arm and single-leg movements log one row per side. */
  sideNumber?: number;
  avgWeight?: number;
  maxWeight?: number;
  volume?: number;
  repCount?: number;
  repsInReserve?: number;
  oneRepMax?: number;
}

/** GET /v6/users/{userId}/external-activities */
export interface ExternalActivity {
  id: string;
  workoutType?: string;
  beginTime: string;
  endTime?: string;
  activeDuration?: number;
  totalDuration?: number;
  distance?: number;
  activeCalories?: number;
  totalCalories?: number;
  averageHeartRate?: number;
  source?: string;
}

/** GET /v6/user-workouts */
export interface UserWorkout {
  id: string;
  createdAt?: string;
  title: string;
  description?: string;
  coachId?: string;
  assetId?: string;
  duration?: number;
  level?: string;
  targetArea?: string;
  bodyRegions?: string[];
  movementIds?: string[];
  accessories?: string[];
  sets?: StoredWorkoutSet[];
}

export interface StoredWorkoutSet {
  movementId: string;
  blockNumber?: number;
  prescribedReps?: number;
  prescribedDuration?: number;
  spotter?: boolean;
  eccentric?: boolean;
  warmUp?: boolean;
}

/** One row of the POST /v6/user-workouts and /v6/user-workouts/estimate payloads. */
export interface WorkoutSetInput {
  movementId: string;
  blockStart: boolean;
  blockNumber: number;
  setGroup: number;
  round: number;
  repetition: number;
  repetitionTotal: number;
  prescribedReps?: number;
  prescribedDuration?: number;
  prescribedResistanceLevel?: number;
  burnout: boolean;
  spotter: boolean;
  eccentric: boolean;
  chains: boolean;
  flex: boolean;
  warmUp: boolean;
  dropSet: boolean;
  weightPercentage: number;
  description: string;
}

/** POST /v6/user-workouts/estimate, duration in seconds */
export interface WorkoutEstimate {
  duration: number;
}

/** POST and GET /v6/users/{userId}/workout-signups */
export interface WorkoutSignup {
  id: string;
  workoutId: string;
  plannedDate: string;
}

/** GET /v6/workouts (the guided library) and /v6/workouts/{id}, which adds sets */
export interface LibraryWorkout {
  id: string;
  title: string;
  shortDescription?: string;
  description?: string;
  coachId?: string;
  duration?: number;
  publishState?: string;
  publishedAt?: string;
  programId?: string;
  level?: string;
  targetArea?: string;
  bodyRegions?: string[];
  type?: string;
  trainingTypeIds?: string[];
  primaryTrainingTypeName?: string;
  movementIds?: string[];
  accessories?: string[];
  sets?: StoredWorkoutSet[];
}

/** GET /v6/coaches */
export interface Coach {
  id: string;
  name: string;
  active?: boolean;
}

/** GET /v6/training-types */
export interface TrainingType {
  id: string;
  name: string;
}

/** GET /v6/users/{userId}/metrics/daily?days=N, dated in the athlete's time zone */
export interface DailyMetric {
  date: string;
  totalVolume: number;
  totalWorkouts: number;
  totalDuration: number;
  totalExternalActivities: number;
  totalTimeUnderTension: number;
}

/** GET /v6/users/{userId}/statistics */
export interface LifetimeStatistics {
  volume?: { total?: number; maxVolumeInWorkout?: number; maxVolumeInAWeek?: number; avgVolumePerWorkout?: number };
  workouts?: {
    total?: number;
    totalDuration?: number;
    avgWorkoutDuration?: number;
    maxWorkoutsPerWeek?: number;
    avgWorkoutsPerWeek?: number;
    totalFreeliftWorkouts?: number;
    totalCustomWorkouts?: number;
  };
  movements?: { total?: number };
  programs?: { total?: number };
}

/** GET /v6/users/{userId}/streaks/current, counted in weeks */
export interface Streak {
  currentStreak: number;
  currentStreakStartDate: string | null;
  maxStreak: number;
  maxStreakStartDate: string | null;
}

/** GET /v6/goals */
export interface Goal {
  id: string;
  name: string;
  active: boolean;
}

/** GET /v6/goal-metrics */
export interface GoalMetric {
  id: string;
  name: string;
  description?: string;
}

/** GET /v6/users/{userId}/metric-scores, keyed by goal metric ID. weekNumber is the ISO week as YYYYWW. */
export type MetricScores = Record<string, Array<{ weekNumber: number; score: number }>>;

/** GET /v6/users/{userId}/target-scores, keyed by goal metric ID */
export type TargetScores = Record<string, Array<{ weekNumber: number; target: number; lowRange: number; highRange: number }>>;
