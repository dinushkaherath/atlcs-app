# frozen_string_literal: true

# One-time Every Verse Counts (Rails/Postgres) exporter for atlcs-app.
#
# Run inside the Rails app on the production server (read-only queries):
#   bin/rails runner /path/to/export_evc.rb -- --out /secure/evc-export.json
#   bin/rails runner /path/to/export_evc.rb -- --campus atl --only users,plans,progress
#
# Options:
#   --out PATH              output bundle (default ./evc-export.json), mode 0600
#   --campus SLUG|georgia|all
#                           default "georgia" (= slug "atl"). Scopes users,
#                           schedules, groups to that campus. Schedules with
#                           no campus are treated as shared and included.
#   --only a,b,c            parts: users,plans,progress,avatars,groups,
#                           messages,leaderboard,raffle (default users,plans,progress)
#   --include-no-campus-users
#                           also export users with campus_id NULL (default: no)
#   --force                 overwrite --out if it exists
#   --encrypt-passphrase-env VAR
#                           encrypt bundle with openssl aes-256-cbc/pbkdf2 using
#                           passphrase from env VAR; writes PATH.enc instead.
#                           (age/GPG externally is equally fine; see README.)
#
# Safety: explicit column allowlists only. Devise tokens, reset/confirmation/
# unlock tokens, sign-in IPs and session data NEVER leave the database.
# Password bcrypt hashes are exported (needed for verify-then-rehash) but
# never printed. Treat the bundle as a credential file.

require "json"
require "digest"
require "time"
require "fileutils"

ALL_PARTS = %w[users plans progress avatars groups messages leaderboard raffle].freeze
DEFAULT_PARTS = %w[users plans progress].freeze

def parse_args(argv)
  opts = { out: "./evc-export.json", campus: "georgia", only: nil, force: false,
           include_no_campus_users: false, encrypt_env: nil }
  args = argv.dup
  args.shift if args.first == "--"
  until args.empty?
    case (arg = args.shift)
    when "--out" then opts[:out] = args.shift || abort("--out needs a path")
    when "--campus" then opts[:campus] = args.shift || abort("--campus needs a slug")
    when "--only" then opts[:only] = args.shift || abort("--only needs a list")
    when "--force" then opts[:force] = true
    when "--include-no-campus-users" then opts[:include_no_campus_users] = true
    when "--encrypt-passphrase-env" then opts[:encrypt_env] = args.shift || abort("--encrypt-passphrase-env needs a var name")
    when "-h", "--help"
      puts File.readlines(__FILE__).grep(/^#/).map { |l| l.sub(/^# ?/, "") }.join
      exit 0
    else abort "unknown option: #{arg} (see --help)"
    end
  end
  opts
end

def parse_parts(value)
  return DEFAULT_PARTS.dup if value.nil?
  return ALL_PARTS.dup if value == "all"

  parts = value.split(",").map(&:strip).reject(&:empty?)
  unknown = parts - ALL_PARTS
  abort "unknown part(s): #{unknown.join(', ')} (valid: #{ALL_PARTS.join(', ')}, all)" unless unknown.empty?

  parts
end

# Canonical JSON identical to lib/bundle.mjs: sorted keys, compact.
def canonical(value)
  case value
  when Hash
    "{" + value.keys.sort.map { |k| "#{JSON.generate(k)}:#{canonical(value[k])}" }.join(",") + "}"
  when Array
    "[" + value.map { |v| canonical(v) }.join(",") + "]"
  else
    JSON.generate(value)
  end
end

conn = ActiveRecord::Base.connection

def select(conn, sql, binds = [])
  conn.select_all(ActiveRecord::Base.sanitize_sql_array([sql, *binds])).to_a
end

# Normalize PG types to JSON-stable values: Time/Date -> ISO8601 string.
def normalize(rows)
  rows.map do |row|
    row.transform_values do |v|
      case v
      when Time, DateTime then v.utc.iso8601
      when Date then v.iso8601
      else v
      end
    end
  end
end

opts = parse_args(ARGV)
parts = parse_parts(opts[:only])
campus_slug = opts[:campus] == "georgia" ? "atl" : opts[:campus]
all_campuses = campus_slug == "all"

campus = nil
unless all_campuses
  campus = select(conn, "SELECT id, name, slug, active_bible_schedule_id FROM campuses WHERE slug = ?", [campus_slug]).first
  abort "campus slug #{campus_slug.inspect} not found; check campuses table (try --campus all to list via psql)" unless campus
end
campus_id = campus && campus["id"]

data = {}

# --- campuses (context for the importer; tiny) ---
data["campuses"] = normalize(
  if all_campuses
    select(conn, "SELECT id, name, slug, active_bible_schedule_id FROM campuses ORDER BY id")
  else
    [campus]
  end
)

# --- users: usernames, emails, profile basics, bcrypt hash ---
if parts.include?("users")
  user_cols = %w[id email username encrypted_password first_name last_name name nickname
                 display_name_preference admin campus_id personal_bible_schedule_id
                 confirmed_at password_change_required created_at updated_at].join(", ")
  sql = "SELECT #{user_cols} FROM users"
  binds = []
  unless all_campuses
    sql += opts[:include_no_campus_users] ? " WHERE (campus_id = ? OR campus_id IS NULL)" : " WHERE campus_id = ?"
    binds << campus_id
  end
  data["users"] = normalize(select(conn, "#{sql} ORDER BY id", binds))
end
user_ids = (data["users"] || []).map { |u| u["id"] }

# --- Bible reading: schedules + portions ---
if parts.include?("plans")
  sql = "SELECT id, name, description, campus_id, bible_version, created_at, updated_at FROM bible_schedules"
  binds = []
  unless all_campuses
    sql += " WHERE (campus_id = ? OR campus_id IS NULL)"
    binds << campus_id
  end
  data["schedules"] = normalize(select(conn, "#{sql} ORDER BY id", binds))
  schedule_ids = data["schedules"].map { |s| s["id"] }
  data["portions"] = if schedule_ids.empty?
                       []
                     else
                       normalize(select(conn,
                                        "SELECT id, bible_schedule_id, title, reading_date, plan_name, created_at, updated_at " \
                                        "FROM reading_portions WHERE bible_schedule_id IN (?) ORDER BY bible_schedule_id, reading_date, id",
                                        [schedule_ids]))
                     end
end

# --- enrollments + reading logs (progress) ---
if parts.include?("progress")
  abort "--only progress requires users and plans in the same export" unless parts.include?("users") && parts.include?("plans")

  schedule_ids = data["schedules"].map { |s| s["id"] }
  if user_ids.empty? || schedule_ids.empty?
    data["enrollments"] = []
    data["reading_logs"] = []
  else
    data["enrollments"] = normalize(select(conn,
                                           "SELECT id, user_id, bible_schedule_id, created_at, updated_at FROM user_bible_schedules " \
                                           "WHERE user_id IN (?) AND bible_schedule_id IN (?) ORDER BY id",
                                           [user_ids, schedule_ids]))
    data["reading_logs"] = normalize(select(conn,
                                            "SELECT rl.id, rl.user_id, rl.reading_portion_id, rl.completed, rl.created_at, rl.updated_at " \
                                            "FROM reading_logs rl JOIN reading_portions rp ON rp.id = rl.reading_portion_id " \
                                            "WHERE rl.user_id IN (?) AND rp.bible_schedule_id IN (?) ORDER BY rl.id",
                                            [user_ids, schedule_ids]))
  end
end

# --- avatars: Active Storage metadata only (files move separately) ---
if parts.include?("avatars")
  abort "--only avatars requires users in the same export" unless parts.include?("users")

  data["avatars"] = if user_ids.empty?
                      []
                    else
                      normalize(select(conn,
                                       "SELECT a.record_id AS user_id, a.name AS attachment_name, b.key AS blob_key, " \
                                       "b.filename, b.content_type, b.byte_size, b.checksum, b.service_name " \
                                       "FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id " \
                                       "WHERE a.record_type = 'User' AND a.record_id IN (?) ORDER BY a.record_id",
                                       [user_ids]))
                    end
end

# --- groups / memberships / messages (archive; importer report-only in v1) ---
if parts.include?("groups") || parts.include?("messages")
  sql = "SELECT id, name, description, owner_id, campus_id, bible_schedule_id, visibility, created_at, updated_at FROM groups"
  binds = []
  unless all_campuses
    sql += " WHERE (campus_id = ? OR campus_id IS NULL)"
    binds << campus_id
  end
  # NOTE: invite_code deliberately not exported (live credential for joining).
  data["groups"] = normalize(select(conn, "#{sql} ORDER BY id", binds))
  group_ids = data["groups"].map { |g| g["id"] }
  if parts.include?("groups")
    data["group_memberships"] = if group_ids.empty?
                                  []
                                else
                                  normalize(select(conn,
                                                   "SELECT id, group_id, user_id, created_at, updated_at FROM group_memberships " \
                                                   "WHERE group_id IN (?) ORDER BY id", [group_ids]))
                                end
  end
  if parts.include?("messages")
    data["group_messages"] = if group_ids.empty?
                               []
                             else
                               normalize(select(conn,
                                                "SELECT id, group_id, user_id, content, channel, created_at, updated_at " \
                                                "FROM group_messages WHERE group_id IN (?) ORDER BY group_id, created_at, id", [group_ids]))
                             end
  end
end

# --- leaderboard exclusions / raffle (archive only; no atlcs home) ---
if parts.include?("leaderboard")
  data["leaderboard_exclusions"] = normalize(select(conn,
                                                    "SELECT id, user_id, bible_schedule_id, created_at, updated_at FROM leaderboard_exclusions ORDER BY id"))
end
if parts.include?("raffle")
  data["raffle_rounds"] = normalize(select(conn,
                                           "SELECT id, bible_schedule_id, window_start, window_end, required_readings, counting_mode, " \
                                           "status, winner_user_id, created_by_id, applied_at, drawn_at, created_at, updated_at " \
                                           "FROM raffle_rounds ORDER BY id"))
  data["raffle_results"] = normalize(select(conn,
                                            "SELECT id, raffle_round_id, user_id, rule_qualified, qualified, required_count, completed_count, " \
                                            "rule_earned_entries, entries_before, earned_entries, entries_at_draw, entries_after, " \
                                            "manual_override, override_reason, reset_reason, created_at, updated_at " \
                                            "FROM raffle_results ORDER BY id"))
end

counts = {}
checksums = {}
data.each do |key, rows|
  counts[key] = rows.length
  checksums[key] = Digest::SHA256.hexdigest(canonical(rows))
end

bundle = {
  "manifest" => {
    "format" => "evc-export", "version" => 1,
    "exported_at" => Time.now.utc.iso8601,
    "source" => "every_verse_counts (Rails)",
    "campus" => all_campuses ? "all" : campus_slug,
    "parts" => parts, "counts" => counts, "checksums" => checksums
  },
  "data" => data
}
json = JSON.generate(bundle)

out = opts[:out]
out = "#{out}.enc" if opts[:encrypt_env] && !out.end_with?(".enc")
abort "#{out} already exists (use --force to overwrite)" if File.exist?(out) && !opts[:force]

FileUtils.mkdir_p(File.dirname(File.expand_path(out)))
if opts[:encrypt_env]
  passphrase = ENV[opts[:encrypt_env]]
  abort "env #{opts[:encrypt_env]} is empty/unset" if passphrase.nil? || passphrase.empty?

  # Pass JSON via stdin; passphrase via env (not argv). Never log either.
  ok = IO.popen(["openssl", "enc", "-aes-256-cbc", "-pbkdf2", "-salt",
                 "-pass", "env:#{opts[:encrypt_env]}", "-out", out], "w") { |io| io.write(json) }
  abort "openssl encryption failed" unless ok && $?.success?
else
  File.write(out, json)
end
File.chmod(0o600, out)

puts "Exported campus=#{bundle['manifest']['campus']} parts=#{parts.join(',')}"
counts.each { |k, v| puts "  #{k}: #{v}" }
puts "Wrote #{out} (mode 0600#{opts[:encrypt_env] ? ', encrypted' : ''}). Treat as a credential file; delete after import."
