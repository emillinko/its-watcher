
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({
    headless: true
  });

  const page = await browser.newPage({
    viewport: {
      width: 1400,
      height: 1200
    }
  });

  const url = process.env.ITS_KENPO_URL;

  const hotels = [
    //"フルーツパーク富士屋ホテル",
    "ラビスタ富士河口湖",
    "ホテルハーヴェスト旧軽井沢",
  ];

  const allEmpty = [];

  try {
    // ==========================================
    // ホテルごとにチェック
    // ==========================================

    for (const hotel of hotels) {
      console.log("================");
      console.log("ホテル:", hotel);

      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 60000
      });

      console.log("現在のURL:", page.url());
      
      console.log(
        "フレーム一覧:",
        page.frames().map(f => f.url())
      );
      
      console.log(
        "ページHTML:",
        (await page.locator("body").innerHTML()).slice(0, 3000)
      );
      console.log("アクセス後URL:", page.url());
      console.log("画面タイトル:", await page.title());
      console.log("画面本文:", (await page.locator("body").innerText()).slice(0, 500));
      
      // ホテルをクリック
      const hotelLink =
        page.getByText(hotel, {
          exact: true
        }).first();

      await hotelLink.waitFor({
        state: "visible",
        timeout: 30000
      });

      await hotelLink.click();

      // カレンダーを待つ
      const calendarLocator =
        page.locator('[id^="tcb"]:visible').first();

      await calendarLocator.waitFor({
        state: "visible",
        timeout: 30000
      });

      // ==========================================
      // 表示月取得
      // ==========================================

      const getVisibleMonth = async () => {
        const calendar =
          page.locator('[id^="tcb"]:visible').first();

        if (await calendar.count() === 0) {
          return null;
        }

        const monthText =
          await calendar
            .locator(".month")
            .first()
            .textContent();

        return monthText
          ? monthText.trim()
          : null;
      };

      let currentMonth =
        await getVisibleMonth();

      console.log(
        "最初の表示月:",
        currentMonth
      );

      if (!currentMonth) {
        throw new Error(
          "カレンダーの月を取得できませんでした"
        );
      }

      // ==========================================
      // 表示月を基準に3ヶ月設定
      // ==========================================

      const match =
        currentMonth.match(
          /(\d{4})年\s*(\d{1,2})月/
        );

      if (!match) {
        throw new Error(
          "表示月の形式を認識できません: " +
          currentMonth
        );
      }

      const startYear =
        Number(match[1]);

      const startMonth =
        Number(match[2]);

      const targetMonths = [];

      for (let i = 0; i < 3; i++) {
        const date =
          new Date(
            startYear,
            startMonth - 1 + i,
            1
          );

        targetMonths.push({
          year: date.getFullYear(),
          month: date.getMonth() + 1
        });
      }

      console.log("================");
      console.log("チェック対象月:");

      for (const item of targetMonths) {
        console.log(
          item.year +
          "年" +
          String(item.month).padStart(2, "0") +
          "月"
        );
      }

      // ==========================================
      // 3ヶ月チェック
      // ==========================================

      for (
        let monthIndex = 0;
        monthIndex < targetMonths.length;
        monthIndex++
      ) {
        const target =
          targetMonths[monthIndex];

        const targetMonthText =
          target.year +
          "年" +
          String(target.month).padStart(2, "0") +
          "月";

        console.log("================");
        console.log(
          "月チェック: " +
          targetMonthText
        );

        const calendar =
          page.locator(
            '[id^="tcb"]:visible'
          ).first();

        await calendar.waitFor({
          state: "visible",
          timeout: 10000
        });

        const monthText =
          await calendar
            .locator(".month")
            .first()
            .textContent();

        console.log(
          "対象月:",
          monthText
            ? monthText.trim()
            : "不明"
        );

        // ========================================
        // 日付・空き状況取得
        // ========================================

        const cells =
          calendar.locator(
            'td[data-join-time]'
          );

        const cellCount =
          await cells.count();

        console.log(
          "日付セル数:",
          cellCount
        );

        for (
          let i = 0;
          i < cellCount;
          i++
        ) {
          const cell =
            cells.nth(i);

          const date =
            await cell.getAttribute(
              "data-join-time"
            );

          const statusElement =
            cell.locator(".icon").first();

          if (
            !date ||
            await statusElement.count() === 0
          ) {
            continue;
          }

          const status =
            await statusElement.textContent();

          if (!status) {
            continue;
          }

          const cleanStatus =
            status.trim();

          console.log(
            date,
            cleanStatus
          );

          if (
            cleanStatus === "○" ||
            cleanStatus === "△"
          ) {
            allEmpty.push({
              hotel: hotel,
              date: date,
              status: cleanStatus
            });
          }
        }

        // ========================================
        // 次の月へ
        // ボタンが無効なら安全に終了
        // ========================================

        if (monthIndex < 2) {
          const nextButton =
            page.locator(
              'input.next-month:visible'
            ).first();

          if (
            await nextButton.count() === 0 ||
            !(await nextButton.isEnabled())
          ) {
            console.log(
              "翌月ボタンが無効のため、月チェックを終了します"
            );
            break;
          }

          await nextButton.click();

          await page.waitForTimeout(500);

          currentMonth =
            await getVisibleMonth();

          console.log(
            "移動後:",
            currentMonth
          );

          if (!currentMonth) {
            console.log(
              "次月の表示確認ができないため終了します"
            );
            break;
          }

          if (
            !currentMonth.includes(
              targetMonths[monthIndex + 1].year +
              "年" +
              String(
                targetMonths[monthIndex + 1].month
              ).padStart(2, "0") +
              "月"
            )
          ) {
            console.log(
              "予定した翌月と異なるため終了します"
            );
            break;
          }
        }
      }
    }

    // ==========================================
    // 結果
    // ==========================================

    console.log("================");

    if (allEmpty.length === 0) {
      console.log(
        "チェックした月に空きなし"
      );
    } else {
      console.log(
        "★★ 空き発見 ★★"
      );

      for (const item of allEmpty) {
        console.log(
          item.hotel,
          item.date,
          item.status
        );
      }

      // ========================================
      // Discord通知
      // ========================================

      const webhookUrl =
        process.env.DISCORD_WEBHOOK_URL_PRIVATE;

      if (!webhookUrl) {
        console.log(
          "DISCORD_WEBHOOK_URL_PRIVATE が設定されていません"
        );
      } else {
        let message =
          "🚨 **ITS健保 空き発見！**\n\n";

        for (const item of allEmpty) {
          message +=
            "🏨 " +
            item.hotel +
            "\n" +
            "📅 " +
            item.date +
            "\n" +
            "空き状況: " +
            item.status +
            "\n\n";
        }

        message +=
          "○ = 空きあり\n" +
          "△ = 残りわずか\n\n" +
          "🔗 **予約サイトはこちら**\n" +
          url;

        const response =
          await fetch(
            webhookUrl,
            {
              method: "POST",
              headers: {
                "Content-Type":
                  "application/json"
              },
              body: JSON.stringify({
                content: message
              })
            }
          );

        if (response.ok) {
          console.log(
            "Discord通知成功！"
          );
        } else {
          console.log(
            "Discord通知失敗:",
            response.status
          );

          console.log(
            await response.text()
          );
        }
      }
    }

  } catch (error) {
    console.error(
      "★★ エラー発生 ★★"
    );

    console.error(
      error.message
    );

    process.exitCode = 1;

  } finally {
    await browser.close();
  }
})();
