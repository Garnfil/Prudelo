CREATE TABLE "chat_request_tombstones" (
	"user_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "gmail_connections" DROP CONSTRAINT "gmail_connections_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "chat_retention_days" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "excerpt_retention_days" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "chat_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_request_tombstones" ADD CONSTRAINT "chat_request_tombstones_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_request_tombstone_owner_request" ON "chat_request_tombstones" USING btree ("user_id","client_request_id");--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "gmail_connections" ADD CONSTRAINT "gmail_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "chat_retention_valid" CHECK ("users"."chat_retention_days" IS NULL OR "users"."chat_retention_days" BETWEEN 1 AND 3650);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "excerpt_retention_valid" CHECK ("users"."excerpt_retention_days" IS NULL OR "users"."excerpt_retention_days" BETWEEN 1 AND 3650);