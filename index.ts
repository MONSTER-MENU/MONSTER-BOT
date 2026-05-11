import {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextChannel,
  Guild,
  GuildMember,
  Message,
  PartialMessage,
} from "discord.js";

const TOKEN = process.env.DISCORD_BOT_TOKEN;

if (!TOKEN) {
  throw new Error("DISCORD_BOT_TOKEN environment variable is not set.");
}

const KEYS_CHANNEL_NAME = "keys";
const VERIFY_CHANNEL_NAME = "verify";
const BUYER_ROLE_NAME = "Buyer";
const EXEMPT_ROLE_NAME = "MONSTER";
const INTERACTION_DELETE_DELAY_MS = 3 * 1000; // 3 seconds

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

async function fetchKeysFromChannel(
  guild: Guild,
  channelName: string
): Promise<string[]> {
  const channel = guild.channels.cache.find(
    (ch) =>
      ch.name.toLowerCase() === channelName.toLowerCase() && ch.isTextBased()
  );

  if (!channel || !channel.isTextBased()) return [];

  const textChannel = channel as TextChannel;
  const messages = await textChannel.messages.fetch({ limit: 100 });

  const keys: string[] = [];
  messages.forEach((msg: Message) => {
    msg.content
      .split("\n")
      .map((line: string) => line.trim())
      .filter((line: string) => line.length > 0)
      .forEach((line: string) => keys.push(line));
  });

  return keys;
}

async function registerCommands(clientId: string): Promise<void> {
  const commands = [
    new SlashCommandBuilder()
      .setName("verify")
      .setDescription("Verify yourself with a key to get the Buyer role")
      .addStringOption((option) =>
        option
          .setName("key")
          .setDescription("Your verification key")
          .setRequired(true)
      )
      .toJSON(),
    new SlashCommandBuilder()
      .setName("setup")
      .setDescription("Show setup instructions for this bot")
      .toJSON(),
  ];

  const rest = new REST({ version: "10" }).setToken(TOKEN as string);
  console.log("Registering slash commands...");
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
  console.log("Slash commands registered.");
}

client.once("ready", async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  await registerCommands(c.user.id);
});

// Instantly delete any regular message in the verify channel (except MONSTER role)
client.on("messageCreate", async (message: Message | PartialMessage) => {
  if (message.partial) return;
  if (message.author.bot) return;

  if (
    !message.channel.isTextBased() ||
    !("name" in message.channel) ||
    (message.channel as TextChannel).name.toLowerCase() !==
      VERIFY_CHANNEL_NAME.toLowerCase()
  ) {
    return;
  }

  const member = message.member;
  if (member) {
    const hasExemptRole = member.roles.cache.some(
      (role) => role.name === EXEMPT_ROLE_NAME
    );
    if (hasExemptRole) return;
  }

  try {
    await message.delete();
  } catch {
    // Already deleted
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const { commandName, guild, member } = interaction;

  if (commandName === "setup") {
    await interaction.reply({
      content: [
        "**Bot Setup Instructions**",
        "",
        "**Channels needed:**",
        `- \`#${KEYS_CHANNEL_NAME}\` — paste your valid keys here, one per line`,
        `- \`#${VERIFY_CHANNEL_NAME}\` — where users run /verify`,
        "",
        "**Role needed:**",
        `- **${BUYER_ROLE_NAME}** — granted on successful verification`,
        "",
        "**Bot permissions needed:**",
        "- Manage Roles",
        "- Manage Messages",
        "- Bot role must be above the Buyer role",
        "",
        "**Usage:**",
        `Users run \`/verify <key>\` in #${VERIFY_CHANNEL_NAME}`,
        `Messages in #${VERIFY_CHANNEL_NAME} are instantly deleted (except **${EXEMPT_ROLE_NAME}** role)`,
      ].join("\n"),
      ephemeral: true,
    });
    return;
  }

  if (commandName === "verify") {
    await interaction.deferReply({ ephemeral: true });

    if (!guild) {
      await interaction.editReply("This command can only be used in a server.");
      scheduleDelete(interaction);
      return;
    }

    // Only allow in the verify channel
    const channel = interaction.channel;
    if (
      !channel ||
      !("name" in channel) ||
      (channel as TextChannel).name.toLowerCase() !==
        VERIFY_CHANNEL_NAME.toLowerCase()
    ) {
      await interaction.editReply(
        `❌ This command can only be used in <#${
          guild.channels.cache.find(
            (ch) =>
              "name" in ch &&
              ch.name.toLowerCase() === VERIFY_CHANNEL_NAME.toLowerCase()
          )?.id ?? VERIFY_CHANNEL_NAME
        }>.`
      );
      scheduleDelete(interaction);
      return;
    }

    const submittedKey = interaction.options.getString("key", true).trim();

    let validKeys: string[];
    try {
      validKeys = await fetchKeysFromChannel(guild, KEYS_CHANNEL_NAME);
    } catch (err) {
      console.error("Error fetching keys:", err);
      await interaction.editReply("An error occurred. Please try again later.");
      scheduleDelete(interaction);
      return;
    }

    if (validKeys.length === 0) {
      await interaction.editReply(
        `No keys found in **#${KEYS_CHANNEL_NAME}**. Ask an admin to add keys there.`
      );
      scheduleDelete(interaction);
      return;
    }

    if (!validKeys.includes(submittedKey)) {
      await interaction.editReply(
        "❌ Invalid key. Please double-check and try again."
      );
      scheduleDelete(interaction);
      return;
    }

    const role = guild.roles.cache.find(
      (r) => r.name.toLowerCase() === BUYER_ROLE_NAME.toLowerCase()
    );

    if (!role) {
      await interaction.editReply(
        `Role **${BUYER_ROLE_NAME}** not found. Ask an admin to create it.`
      );
      scheduleDelete(interaction);
      return;
    }

    const guildMember = member as GuildMember;

    if (guildMember.roles.cache.has(role.id)) {
      await interaction.editReply(
        `✅ You already have the **${BUYER_ROLE_NAME}** role!`
      );
      scheduleDelete(interaction);
      return;
    }

    try {
      await guildMember.roles.add(role);
      await interaction.editReply(
        `✅ Key verified! You have been given the **${BUYER_ROLE_NAME}** role. Welcome!`
      );
      console.log(
        `Granted ${BUYER_ROLE_NAME} to ${guildMember.user.tag} in ${guild.name}`
      );
    } catch (err) {
      console.error("Error assigning role:", err);
      await interaction.editReply(
        "✅ Key valid, but I could not assign the role. Check my permissions."
      );
    }

    scheduleDelete(interaction);
  }
});

function scheduleDelete(
  interaction: import("discord.js").ChatInputCommandInteraction
): void {
  setTimeout(async () => {
    try {
      await interaction.deleteReply();
    } catch {
      // Already gone
    }
  }, INTERACTION_DELETE_DELAY_MS);
}

client.login(TOKEN);
