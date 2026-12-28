
const { chromium } = require("playwright");
const fs = require("fs");

const BOOKING_URL =
  "https://book.jkokusai.co.jp/booking/recommender?code=019f83ee-4c90-7c5f-adef-c5b9401ae037&checkin=2027%2F01%2F30&checkout=2027%2F01%2F31&type=plan&is_day_use=false&adults=5&kids_tiers=%5B%5D&room_count=1&mcp_currency=JPY";

const HISTORY_FILE = "joetsu_notified.json";
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL_PRIVATE;

async function sendDiscord(message) {
  if (!WEBHOOK_URL) {
    throw new Error("DISCORD_WEBHOOK_URL_PRIVATE が設定されていません");
  }

  const response = await fetch(WEBHOOK_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      content: message
    })
  });

  if (!response.ok) {
    throw new Error(`Discord通知エラー: HTTP ${response.status}`);
  }

  console.log("Discord通知成功");
}

function readHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    }
  } catch (error) {
    console.log("通知履歴の読み込みに失敗しました");
  }

  return { available: false };
}

function saveHistory(history) {
  fs.writeFileSync(
    HISTORY_FILE,
    JSON.stringify(history, null, 2),
    "utf8"
  );
}

async function checkAdults(page, adults) {
  console.log(`===== 大人${adults}名を検索 =====`);

  const targetUrl = BOOKING_URL.replace(
    "adults=5",
    `adults=${adults}`
  );

  const apiResponsePromise = page.waitForResponse(
    response => {
      const url = decodeURIComponent(response.url());

      return (
        url.includes("/book/hotels/9365/rooms?") &&
        url.includes("2027/01/30") &&
        url.includes("2027/01/31") &&
        url.includes("type=plan") &&
        (
          url.includes(`adults]=${adults}`) ||
          url.includes(`adults=${adults}`)
        )
      );
    },
    { timeout: 60000 }
  );

  await page.goto(targetUrl, {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });

  const apiResponse = await apiResponsePromise;

  console.log(`大人${adults}名 APIステータス:`, apiResponse.status());

  if (!apiResponse.ok()) {
    const errorText = await apiResponse.text();

    throw new Error(
      `大人${adults}名 APIエラー: HTTP ${apiResponse.status()} ${errorText}`
    );
  }

  const result = await apiResponse.json();
  const plans = result.plans || [];

  console.log(`大人${adults}名 プラン数:`, plans.length);

  if (plans.length > 0) {
    console.log(`大人${adults}名 取得プラン詳細:`);
    plans.forEach((plan, index) => {
      console.log(
        `プラン${index + 1}:`,
        JSON.stringify(plan)
      );
    });
  }

  return {
    adults,
    count: plans.length
  };
}

async function main() {
  console.log("ホテルグリーンプラザ上越 空室チェック開始");

  const browser = await chromium.launch({
    headless: true
  });

  try {
    const context = await browser.newContext({
      viewport: {
        width: 1400,
        height: 1000
      },
      locale: "ja-JP"
    });

    const page = await context.newPage();

    const results = [];

    for (let adults = 1; adults <= 5; adults++) {
      const result = await checkAdults(page, adults);
      results.push(result);
    }

    const availableResults = results.filter(
      result => result.count > 0
    );

    const available = availableResults.length > 0;

    console.log("===== 全人数の検索結果 =====");

    results.forEach(result => {
      console.log(
        `大人${result.adults}名: ${result.count}プラン`
      );
    });

    console.log(
      "今回の空室判定:",
      available ? "空室あり" : "空室なし"
    );

    const history = readHistory();

    if (available && !history.available) {
      const details = availableResults
        .map(result =>
          `・大人${result.adults}名：${result.count}プラン`
        )
        .join("\n");

      const message =
        "【ホテルグリーンプラザ上越 空室通知】\n" +
        "2027年1月30日（土）チェックイン\n" +
        "2027年1月31日（日）チェックアウト\n" +
        "子ども0名・1室\n\n" +
        "予約可能なプランが見つかりました！\n" +
        details +
        "\n\n予約ページ：\n" +
        BOOKING_URL;

      await sendDiscord(message);

    } else if (available && history.available) {
      console.log("すでに通知済みのため通知をスキップします");

    } else {
      console.log("空室なし。通知は行いません");
    }

    saveHistory({
      available,
      checked_at: new Date().toISOString(),
      results
    });

    console.log("通知履歴を保存しました");
    console.log("ホテルグリーンプラザ上越 空室チェック終了");

  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error("チェック失敗:", error);
  process.exit(1);
});
