CREATE TYPE "public"."game_end_reason" AS ENUM('checkmate', 'resignation', 'timeout', 'abandonment', 'agreement', 'stalemate', 'insufficient_material', 'threefold_repetition', 'fifty_move');--> statement-breakpoint
CREATE TYPE "public"."game_result_code" AS ENUM('1-0', '0-1', '1/2-1/2');--> statement-breakpoint
CREATE TYPE "public"."game_status" AS ENUM('active', 'finished');--> statement-breakpoint
CREATE TYPE "public"."side" AS ENUM('w', 'b');--> statement-breakpoint
CREATE TYPE "public"."time_control_bucket" AS ENUM('bullet', 'blitz', 'rapid');--> statement-breakpoint
CREATE TABLE "games" (
	"id" text PRIMARY KEY NOT NULL,
	"white_id" text NOT NULL,
	"black_id" text NOT NULL,
	"time_control" jsonb NOT NULL,
	"status" "game_status" DEFAULT 'active' NOT NULL,
	"result" "game_result_code",
	"result_reason" "game_end_reason",
	"pgn" text,
	"final_fen" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "moves" (
	"game_id" text NOT NULL,
	"ply" integer NOT NULL,
	"san" text NOT NULL,
	"uci" text NOT NULL,
	"time_spent_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "moves_game_id_ply_pk" PRIMARY KEY("game_id","ply")
);
--> statement-breakpoint
CREATE TABLE "rating_history" (
	"user_id" text NOT NULL,
	"game_id" text NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rating_history_game_id_user_id_pk" PRIMARY KEY("game_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "ratings" (
	"user_id" text NOT NULL,
	"time_control_bucket" time_control_bucket NOT NULL,
	"rating" integer DEFAULT 1500 NOT NULL,
	"deviation" integer DEFAULT 350 NOT NULL,
	"volatility" integer DEFAULT 60 NOT NULL,
	"games_played" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ratings_user_id_time_control_bucket_pk" PRIMARY KEY("user_id","time_control_bucket")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_white_id_users_id_fk" FOREIGN KEY ("white_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_black_id_users_id_fk" FOREIGN KEY ("black_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moves" ADD CONSTRAINT "moves_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rating_history" ADD CONSTRAINT "rating_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rating_history" ADD CONSTRAINT "rating_history_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "games_white_id_ended_at_idx" ON "games" USING btree ("white_id","ended_at");--> statement-breakpoint
CREATE INDEX "games_black_id_ended_at_idx" ON "games" USING btree ("black_id","ended_at");--> statement-breakpoint
CREATE INDEX "rating_history_user_id_idx" ON "rating_history" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ratings_bucket_rating_idx" ON "ratings" USING btree ("time_control_bucket","rating");