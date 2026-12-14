Viết kịch bản và kế hoạch Frame có chibi bằng tiếng Việt cho trang api-flow theo ba nhịp liên tiếp: Đầu vào -> Gửi đi -> Trả về.

Giữ cùng một ví dụ cụ thể xuyên suốt cả ba nhịp trên cùng một dòng biên bản họp.
- Nhịp 1 (id: input, page: api-flow, chibi.pose: neutral, chibi.highlight.targetId: beat-input): giới thiệu dòng văn bản đầu vào trong tệp meeting.txt.
- Nhịp 2 (id: send, page: api-flow, chibi.pose: point-right, chibi.highlight.targetId: beat-send): gọi đích danh trường nhận dữ liệu body.text khi gửi yêu cầu POST /summary.
- Nhịp 3 (id: result, page: api-flow, chibi.pose: neutral, chibi.highlight.targetId: beat-result): nêu rõ kết quả trả về tại response.summary từ chính dòng văn bản đó.

Mỗi nhịp viết lời đọc ngắn, tự nhiên, bám sát dữ liệu nhìn thấy trên thẻ tương ứng và điền caption ngắn gọn.
