package com.example;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class AppTest {
    @Test
    void answersOk() {
        assertEquals("ok\n", App.body());
    }
}
